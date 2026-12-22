# PATworks capabilities in the port

Every public capability of PATworks (the MATLAB toolbox, commit 432f9a3), as inventoried from its source, tests and fixtures, and where it stands in this port. *Value* is the inventory's judgement of its worth for process analytics (core, high, medium, low); *browser* how well it suits WebAssembly in a browser. Batches are the porting plan's (in priority order): 1 pipeline and preprocessing, 2 outlier diagnostics, 3 PLS family and selection, 4 model-selection workflows, 5 baselines and Raman preprocessing, 6 calibration transfer and monitoring, 7 identification and mixtures. "Upstream 432f9a3 is ahead" marks what PATworks changed since commit 987286c, the reference until wave 9, that this port does not have yet. "Not planned for the browser" gives the reason (no reproducible random stream, research-grade optimisers, imaging, and so on).

Summary: 1 not yet scheduled, 1 planned, 50 not planned for the browser, 0 later, 147 ported, 47 partly ported, 0 in progress (of 246). Status as of this commit; the README says what each ported piece is checked against.

## patworks

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `Pipeline` | ported | core | easy |  |
| `Transformer` | ported | core | easy |  |
| `doctor` | not planned for the browser | low | hard | new in 432f9a3; it diagnoses the MATLAB path and installation. The page's build identity is in `web/pkg/build.json`. |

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
| `BEADS` | not planned for the browser | low | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. 432f9a3 adds `Solver="pcg"` (default "original", unchanged); not planned either |
| `BlockScaler` | ported | medium | easy | pw.blockScale; inverseTransform on `pw.fitSteps([step])` |
| `CenteredVectorNormalizer` | ported | low | easy | pw.centeredVectorNormalize |
| `ConstantBaseline` | ported | low | easy | index positions 0-based; pw.constantBaseline |
| `DirectOrthogonalization` | partly ported | medium | moderate | `pw.directOrthogonalization`; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()`, `discriminantAnalysis()`, `knnRegression()`, `cls()` and `pacls()` pipelines, `plsdaPathSearch`, the deletion refit (`method: "refit"`) and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`); directions beyond the residual's rank removed as zero (PATworks: arbitrary) |
| `EISC` | ported | low | moderate | one response column; without `constituentSpectra` refused before the classifiers and in `plsdaPathSearch` (`INVALID_STEP`: class labels, as PATworks) |
| `EPO` | partly ported | high | moderate | `pw.epo` with `xExternal` / `externalSampleIDs` as step options (PATworks' fit metadata; no legacy `SampleIDs` fallback); pipeline step refitted on every training fold, the external spectra whole in each; in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines (fit, predict, crossValidate refitting it per fold) and refitted on every replicate of `bootstrapPLS` / `bootstrapPCA` (wave 8); refused (`UNSUPPORTED_PIPELINE`) in `knnRegression()`, `cls()` and `pacls()` pipelines, `plsdaPathSearch`, the deletion refit (`method: "refit"`) and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold); `preprocess()` refuses it (`INVALID_OPTION`); allowed in `selectSamples` steps (learns no references) |
| `estimateDetectorNoise` | not planned for the browser | low | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `FeatureModeScaler` | ported | low | easy | pw.featureModeScale; fiberCenters and inverseTransform (with the centres) on `pw.fitSteps([step])` |
| `FittedImputer` | partly ported | medium | easy | a fitted object (pw.fittedImputer) and a pipeline step (pw.fittedImputerStep, refitted per fold): as the first step NaN spectra fit, predict and crossValidate in pls()/pcr()/mlr() pipelines, and pass the fitted pipeline's transform, score and predictionDiagnostics (PATworks Pipeline transform/score/diagnostics) and latentDiagnostics (every cohort); sampleDiagnostics, studentizedResiduals, regressionInfluence, cooksDistance, modelContributions, plsInnerRelations and limitOfDetection refuse NaN (NON_FINITE), as their PATworks functions (finite matrices only); as the first step also in gridSearch, randomSearch and nestedValidate on NaN spectra, refitted per fold (wave 9); refused (UNSUPPORTED_PIPELINE, when the pipeline is built) before the other pipeline kinds' models, and in `bootstrapPLS` / `bootstrapPCA` (UNSUPPORTED_PIPELINE); the other workflows still refuse NaN |
| `GaussianSmoother` | ported | low | easy |  |
| `GLSW` | partly ported | high | moderate | `pw.glsw`, every Mode/Normalization/Center/ApplyMean; `xExternal`, `externalSampleIDs`, `xReference` as step options, grouped mode on `dataset.groups`; pipeline step refitted on every training fold; in `plsda()`, `simca()`, `knn()` and `discriminantAnalysis()` pipelines and refitted on every replicate of `bootstrapPLS` / `bootstrapPCA`, the rows' groups resampled with them (wave 8); refused (`UNSUPPORTED_PIPELINE`) in `knnRegression()`, `cls()` and `pacls()` pipelines, `plsdaPathSearch`, the deletion refit (`method: "refit"`) and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold); `preprocess()` refuses it (`INVALID_OPTION`); allowed in `selectSamples` steps (learns no references) (PATworks' BatchMonitor takes it as a template) |
| `GroupCenter` | partly ported | medium | easy | a fitted object (pw.groupCenter) and a pipeline step (pw.groupCenterStep) on dataset.groups, refitted per fold in crossValidate, gridSearch and screenPLS (the dataset's groups sliced per fold); mode "within" in pls()/pcr()/mlr() pipelines only, whose predict, transform, score and diagnostics (sampleDiagnostics, latentDiagnostics, limitOfDetection, summarizeWorkflow's triage) take the rows' groups; before plsda() (any mode) and in mode "within" before the other pipeline kinds' models refused when the pipeline is built (UNSUPPORTED_PIPELINE); mode "centroid" runs, refitted per fold, before knn/simca/discriminantAnalysis/knnRegression and the wave-7 regressors; refused in `bootstrapPLS` / `bootstrapPCA` (UNSUPPORTED_PIPELINE); no MetadataField (one groups list per dataset) |
| `IModPolyBaseline` | ported | medium | easy |  |
| `LOWESSSmoother` | ported | low | easy |  |
| `MinMaxScaler` | ported | low | easy | pw.minMaxScale; inverseTransform on `pw.fitSteps([step])` |
| `ModifiedSincFilter` | ported | medium | easy |  |
| `normalizationReport` | ported | medium | easy | every ported normaliser (VSN is not); no FeatureNames column; pw.normalizationReport |
| `OPLEC` | ported | medium | moderate | one response column; warnings in `warnings`; refused before the classifiers and in `plsdaPathSearch` (`INVALID_STEP`: class labels, as PATworks) |
| `OPLSFilter` | partly ported | medium | easy | `pw.oplsFilter`; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()`, `discriminantAnalysis()`, `knnRegression()`, `cls()` and `pacls()` pipelines, `plsdaPathSearch`, the deletion refit (`method: "refit"`) and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`) |
| `OSC` | partly ported | medium | moderate | `pw.osc`, wold / sjoblom / fearn; pipeline step refitted on every training fold; one response in pipelines (raw `OrthogonalFilter` binding: several); refused (`UNSUPPORTED_PIPELINE`) in `plsda()`, `simca()`, `knn()`, `discriminantAnalysis()`, `knnRegression()`, `cls()` and `pacls()` pipelines, `plsdaPathSearch`, the deletion refit (`method: "refit"`) and `batchMonitor` (`gridSearch`, `nestedValidate` and `permutationTest` refit pls/pcr/mlr candidates with it per fold; `bootstrapPLS` refits it on every replicate, `bootstrapPCA` refuses it: no responses); `preprocess()` and `selectSamples` refuse it (`INVALID_OPTION`); fearn beyond min(n, p) components refused |
| `PoissonScaler` | ported | medium | easy | pw.poissonScale; scaleFactors and inverseTransform (rowFactors) on `pw.fitSteps([step])`, divisors also through normalizationReport |
| `PQN` | ported | medium | easy | pw.pqn; dilutionFactors and inverseTransform (factors) on `pw.fitSteps([step])`, also through normalizationReport |
| `PSplineSmoother` | ported | low | easy | Lambda=0 on a singular system: dense LU fallback (arbitrary numbers, as MATLAB's `\`) |
| `ReferenceBaseline` | ported | medium | easy | index End exclusive and 0-based; pw.referenceBaseline |
| `removeCosmicRays` | not planned for the browser | medium | moderate | L-XL effort, and they need replicate/dark data in the data model. Revisit if Raman users ask. |
| `SIMCADerivative` | ported | medium | easy |  |
| `SNIPBaseline` | ported | medium | easy |  |
| `SpectralBandFeatures` | partly ported | medium | easy | pw.fitStep only: not a pipeline step (PATworks' is a Pipeline transformer; the chain maps output columns to input variables, which band measures are not); no intensity units, so no FeatureUnits on the output and no BandUnits check (mixed units in a band) |
| `SplineBaseline` | ported | low | easy | Indices 0-based |
| `SubsetSNV` | ported | medium | easy | pw.subsetSNV |
| `TopHatBaseline` | ported | low | easy |  |
| `VastScaler` | ported | low | easy | pw.vastScale; inverseTransform on `pw.fitSteps([step])` |
| `VSN` | not planned for the browser | medium | hard | bit parity needs MATLAB mrg32k3a randi/randperm. Port the transform-from-fitted-weights only if asked. |
| `WaveletDenoiser` | ported | low | easy |  |

## decomposition

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `PCA` | partly ported | core | easy | `pw.pca()`: NumComponents as a count, a variance fraction or all, Whiten, Solver "full" and "covariance_eigh" (and the port's "auto"), StoreCovariance, MissingX "em" (EM imputation, with `converged`, `lastRelativeChange`, `maxAbsImputed` and `maxAbsObserved`) and "tsr"/"pmp" for new rows with gaps (rank-deficient rows by minimum norm without squaring the condition number), transform, transformLatent, inverseTransform, diagnostics, modelContributions; missing: Solver "randomized" (MATLAB's `randn` stream; Seed, Oversamples, PowerIterations), PCA as a pipeline step; note: "covariance_eigh" is O(p³) (about 53 s at 786 × 2729) and each "em" iteration is a full exact PCA (1.8–3 s at 786 × 2729, up to MaxIterations = 500) |
| `Autoencoder` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `ConvAutoencoder` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `KernelPCA` | not planned for the browser | low | moderate | exploration only, O(n^2) or random. |
| `MCR` | ported | high | moderate | `pw.mcr`: masks, closure, known and initial spectra, MATLAB-stream random starts, history, predict, score; no NJobs (one thread) or Execution records |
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
| `PLS` | partly ported | core | easy | every Algorithm for one response (`pls({ algorithm })`: "ikpls1", "ikpls2", "simpls", "dspls", with PATworks' score scale), Scale, transform, score, `latentVariables()`; several responses are the raw `Pls2Model` binding (IKPLS 1 and 2); crossValidate's fold and partition routes and the refitting workflows fit algorithm 1 in their folds (crossValidate's split loop, for a design that is not a partition, refits the chosen algorithm); missing: MissingX/MissingY/StoreCovariance, single precision |
| `MLR` | ported | medium | easy | one response, FitIntercept, Scale; JS `mlr()` in pipelines and crossValidate; diagnostics(X, Y) as `fitted.predictionDiagnostics()` (`diagnostics()` is the port's outlier API, refused for MLR), `fitted.score()`; NJobs not applicable (one thread) |
| `PCR` | ported | medium | easy | one response, FitIntercept, Scale; JS `pcr()` in pipelines, crossValidate with the RMSECV per component, transform, `latentVariables()` (XScores, XLoadings, variances, ScoreCoefficients), diagnostics(X, Y) as `fitted.predictionDiagnostics()`, score; `diagnostics()` reads it as the PCA of X; NJobs not applicable (one thread) |
| `bayesianCLS` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `BiasCorrectedRegressor` | ported | high | easy | one response in JS (`pw.biasCorrected`, wrapping any fitted pipeline or correction), q responses in Rust; least-squares and robust, `Input="predictions"`; statistics; `score` (R²); no `diagnostics()` (use `pw.evaluate`) |
| `CLS` | ported | high | moderate | `pw.fitCLS` (every algorithm, IOT with EstimateScale), `pw.cls()` in pipelines (fixed library or one analyte); no NJobs or Execution records; the axis guard is the dataset's |
| `CNN1D` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `ConsistencyRegressor` | not planned for the browser | low | moderate | optimiser- or MCMC-heavy research methods with no parity. |
| `correctBias` | ported | high | easy | `pw.correctBias(model, dataset, options)` |
| `DomainInvariantPLS` | ported | medium | moderate | `pw.domainInvariantPls({ components, regularization, preprocessing }).fit(source, target)`: labelled source and unlabelled target datasets; predictions centred on the target (default) or source mean; one response; no Metadata/persistence |
| `GaussianProcess` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `GradientBoosting` | not planned for the browser | low | moderate | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `HuberPLS` | ported | medium | easy | pipeline model `pw.huberPls()` (fit, predict, transform, crossValidate refitting every fold); TuningConstant (Inf = PLS), MaxIterations, Tolerance, Scale; training weights and convergence in `details` |
| `KernelPLS` | partly ported | low | easy | pipeline model `pw.kernelPls()`; rbf, polynomial and linear kernels, KernelScale auto or fixed, Degree, Offset, Scale; transform gives the scores; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `KNN` | ported | low | easy | Euclidean, cosine and shrunk Mahalanobis distances, equal / 1/d / 1/d² weights, Scale, findNeighbors; q responses in Rust and the `KnnRegressorModel` binding, one in JS: `pw.knnRegression()` ends a pipeline (crossValidate refits per fold, evaluate); `diagnostics()` refused (`pw.evaluate` gives the residuals and metrics) |
| `LocallyWeightedPLS` | partly ported | medium | easy | pipeline model `pw.locallyWeightedPls()`; NumNeighbors, Localization, DistanceSpace scores/x, Euclidean or Mahalanobis, NumGlobalComponents, Scale; `localDetails()` gives neighbours and weights; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `LSSVM` | partly ported | medium | easy | pipeline model `pw.lssvm()`; linear, rbf, polynomial and sigmoid kernels, Gamma, KernelScale, Degree, Coef0, Scale; closed-form leave-one-out residuals; missing: several responses (PATworks takes a response matrix; datasets carry one) |
| `MLP` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `MultiBlockRegressor` | partly ported | medium | easy | `pw.multiBlockRegressor({ estimator, preprocessing, join, blockScaling }).fit(blocks, { y, sampleIds })`: named blocks matched by sample id, strict or inner join, per-block preprocessing, unit-variance block scaling, any model step or pipeline as estimator; no Metadata functions; missing: several responses (PATworks' fit takes a response matrix; `y` here is one response) |
| `PACLS` | ported | medium | easy | `pw.fitPACLS` (supplied, reduced, residual and prediction-time shapes), `pw.pacls()` in pipelines (fixed library or one analyte) |
| `PairedBarlowRegressor` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `PredictionEnsemble` | partly ported | low | easy | `pw.predictionEnsemble(members, { method, weights, cvWeighting, numWeightFolds, seed, groups })`; mean, fixed weights, CV weights (1/MSE), median; crossValidate, gridSearch and permutationTest refit it per fold; CV-weight folds are this port's shuffled k-fold (not MATLAB's stream); missing: several responses (PATworks' fit takes a response matrix; datasets carry one) |
| `PredictorEnvelope` | not planned for the browser | low | hard | optimiser- or MCMC-heavy research methods with no parity. |
| `RandomForest` | not planned for the browser | low | hard | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `RobustPLS` | not planned for the browser | medium | hard | FAST-MCD random subsets. Only Alpha=1 is deterministic, and that equals classical PCA/PLS. |
| `SBC` | ported | medium | easy | `pw.sbc({ analyteSpectrum, numNoiseComponents, regularization, center, scale, concentrationOffset }).fit(noise)`; coefficients, unit response, noise SD, noise eigenvalues and rank in `details`; fit takes no responses, so `NoiseCalibrationOnly` cannot arise; no `diagnostics`/`score` (use `pw.evaluate`) |
| `SplitConformalRegressor` | partly ported | medium | easy | JS `pw.splitConformal()` around a pls/pcr/mlr, huberPls/kernelPls/locallyWeightedPls/lssvm/sport, cls/pacls or knnRegression pipeline (wave 8: the last three): makeSplits hold-out on MATLAB's `mt19937ar`, whole groups (`groups: true` for GroupField), marginal and joint scores (several responses in Rust, one in JS), `fitCalibration`, finite-sample quantile; no `predictionEnsemble()`, arbitrary MATLAB estimators, SampleMetadataFields or saved models |
| `SPORT` | ported | medium | easy | pipeline model `pw.sport({ views, components })`: views are lists of unsupervised preprocessing steps; per-view contributions; no selector steps inside views |
| `SVR` | not planned for the browser | low | moderate | a large SMO port for low PAT value. T2/Q covers novelty detection. |

## classification

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CNN1D` | not planned for the browser | low | unsuitable | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `DiscriminantAnalysis` | ported | medium | easy | LDA, QDA, Pooling and Regularization (Friedman's RDA, shrinkage raised along PATworks' ladder), priors; predict, predictProba, decisionFunction, diagnostics, Coefficients and Constants; JS `pw.discriminantAnalysis()` in pipelines, crossValidate and evaluate |
| `GradientBoosting` | not planned for the browser | low | moderate | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `KNN` | ported | low | easy | the distances, weights and ties of `regression.KNN`'s entry; predict, predictProba (vote shares), findNeighbors; JS `pw.knn()` in pipelines, crossValidate and evaluate, `neighbors()` |
| `MLP` | not planned for the browser | low | hard | they need an NN training stack, cannot match MATLAB RNG or Deep Learning Toolbox, and add little for small NIR/Raman sets. |
| `PLSDA` | partly ported | high | easy | indicator PLS2 (algorithms 1 and 2, Scale), centroids, predict, predictProba, decisionFunction, predictClassPath, score; JS `pw.plsda()` in pipelines, crossValidate and plsdaPathSearch, labels as `dataset.classes`; `fitted.sampleDiagnostics()`; missing: MissingX ("em", "tsr", "pmp"), single precision, diagnostics() (scores and Q; refused) |
| `RandomForest` | not planned for the browser | low | hard | the seeded trees kernel cannot be reproduced and their value is low. The GB classifier has a numpy reference if ever wanted. |
| `SIMCA` | ported | high | moderate | class PCAs, Q (Jackson–Mudholkar, moment fallback, floor) and T² limits, the four rules, strict and most-probable labels, diagnostics, per-class components; JS `pw.simca()` in pipelines, crossValidate and evaluate (membership report); a strict label not assigned is `null` (PATworks: `""`, with numeric classes turned into text), scored as text as `SIMCA.score` does, in crossValidate too (where PATworks' crossValidate would raise InvalidLabels for numeric classes); crossValidate counts notAssigned, ambiguous and rejected; no NJobs (classes fitted in turn) |
| `SVMDA` | not planned for the browser | medium | moderate | a large SMO port for low PAT value. T2/Q covers novelty detection. |

## modelSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `crossValidate` | partly ported | core | easy | PLS1, PCR or MLR after a preprocessing chain, pooled and per-group scoring; PLS-DA with pooled accuracy, balanced accuracy and MCC per component count; predefined folds (`foldIds`: whole numbers from 0 coded by sorted value, text by first appearance, as resolveSplits) on every route; any `pw.makeSplits` design as `splits` (fold k = split k; a partition runs as its fold ids, whatever the scoring options, with the split and pooled predictions added when one is given; holdout, repeats, time windows and partial designs refit regression, cls and pacls pipelines on each split, with scoring, aggregation, weights, split and pooled predictions, testCounts, isPartition); no `Groups` refusal (a warning), Metadata, ReturnModels; non-partition designs not for classifier pipelines; `scoring` (a metric name, "rpd" / "rpdsep" and their aliases included, or a function), `weights` / `sampleWeights` and `aggregation` honoured for every pipeline kind and design, unknown option names refused (wave 9); no `Scoring="model"`; upstream 432f9a3 is ahead: the `EMConverged` / `EMConvergence` fields (no EM in the port's pipelines) |
| `makeSplits` | ported | core | easy | JS `pw.makeSplits`: every method (kfold/random, group, stratified, venetian and contiguous with Labels, loo, predefined, holdout, time, group-time), Groups, Labels/Classes, partial FoldIDs locks, NumRepeats, time options, on MATLAB's `mt19937ar` stream (makeSplits uses only full `randperm(stream, n)`, which the port reproduces); 0-based rows; crossValidate's own `method: "kfold"` keeps the port's older generator |
| `plsPathSearch` | partly ported | core | easy | JS `pw.plsPathSearch` over gridSearch: several recipes, PLS component paths shared per fold, scoring (names or a callback), direction, aggregation, ScoreTolerance (absolute), modelOptions.scale, refit, errorAction, groups check (GROUP_LEAKAGE), weights; designs that are partitions only (foldIds or split options), no Metadata, NJobs; the same component path for PCR through crossValidate |
| `selectSamples` | ported | high | easy | Kennard-Stone and DUPLEX on X, preprocessed X, PCA scores or y, by row or group; JS `pw.selectSamples`, `assignRoles` |
| `bootstrapPCA` | partly ported | medium | moderate | JS `pw.bootstrapPCA` (components, optional preprocessing steps, orthogonal filters and smoothers refitted on every replicate; steps that need responses refused with MissingResponse): the bootstrapPLS machinery, loadings and scores, ExtraComponents; resamples from one `mt19937ar` stream, not PATworks' mrg32k3a substreams (other draws for a seed); no Metadata, NJobs; selector, GroupCenter and FittedImputer steps refused |
| `bootstrapPLS` | partly ported | medium | moderate | JS `pw.bootstrapPLS` (PLS1 pipelines, orthogonal filters and smoothers refitted on every replicate and jackknife set, as PATworks refits the whole pipeline; wave 8): samples, groups, moving-block and wild resampling, correlation/Procrustes alignment, percentile/basic/BC/BCa with jackknife, sup-t bands, OOB and jackknife+ predictions; resamples from one `mt19937ar` stream, not PATworks' mrg32k3a substreams (other draws for a seed); no Metadata/SampleMetadata, NJobs; selector steps (VIPSelector/SRSelector included) refused up front, GroupCenter and FittedImputer steps refused (UNSUPPORTED_PIPELINE) |
| `gridSearch` | partly ported | high | easy | JS `pw.gridSearch` over pipelines (preprocessing options, selector options refitted per fold — FoldPLS, IntervalPLS, CARS, MC-UVE, SPA, CovSel, rPLS through crossValidate's chain route — and components; pipelines ending with the wave-7 regressors, `knnRegression()`, `cls()` or `pacls()`, pls/pcr/mlr pipelines with orthogonal filters, and `predictionEnsemble` refitted per fold), named metrics or a callback, pooled or mean-fold, weights, record/error, refit; shared row-wise prefixes and component paths; at most 1000 candidates; no `Scoring="model"`, classifiers, `Groups` refusal (a warning), `Metadata`, `NJobs`; grid folds fit IKPLS 1 whatever the `pls()` algorithm (PATworks fits the candidate's own; about 4e-15 relative on beer); NaN spectra for FittedImputer-first candidates, others recorded as failed with `errorId`; `allowNonconvergedEM` checked, without effect (no EM models) (wave 9) |
| `imputedCrossValidate` | partly ported | low | easy | JS `pw.imputedCrossValidate`: pls()/pcr()/mlr() templates, the imputer fitted per fold (crossValidate with the imputer first); crossValidate's options, `splits` included (any makeSplits design, the imputer refitted per split; scoring, aggregation and weights on every design); no Groups, ReturnModels, no classifiers |
| `intervalPLSSearch` | partly ported | high | easy | JS `pw.intervalPLSSearch` (the page's Model checks card uses it): windows of `Width`/`Step` or `PhysicalIntervals`, mandatory and excluded features, preprocessing fitted per fold on the full spectrum (`steps`, `preprocessingCandidates`), counts from one coefficient path, any regression scoring, pooled or mean-fold, ErrorAction, refit; exact IKPLS fits (no batched engines); fold ids only (no partial `Splits`), no `SampleWeights`, callback scoring, `NJobs`, PLS options other than `Scale`, `Work`/`Execution` reports, `Groups` leakage check (a warning) |
| `intervalSteps` | ported | medium | easy | JS `pw.intervalSteps`: one `selectFeatures` step per window (one or several widths, steps, `physicalIntervals`, mandatory and excluded features), 0-based variables |
| `multiIntervalPLSSearch` | partly ported | high | moderate | JS `pw.multiIntervalPLSSearch` (the page's Model checks card uses it): forward, backward and exhaustive combinations, `MinIntervals`/`MaxIntervals`, `ImprovementTolerance`, `StopOnNoImprovement`, `MaxCandidates`, refit; no `Strategy="genetic"` (MATLAB `randperm` stream: `NOT_PORTED`); otherwise the limits of `intervalPLSSearch` |
| `nestedValidate` | partly ported | high | easy | JS `pw.nestedValidate` with any search callback; outer folds from split options or `foldIds`; groups kept at both levels (default inner: leave one group out); `innerSplits` (InnerSplitsFcn) and inner `labels`/`foldIds` given for every original row and sliced (`foldIds` without a method: locks on the default kfold, as buildInnerSplits), inner designs by `pw.makeSplits` with the training rows' groups and the outer fold's seed; inner and outer designs must be partitions (time, holdout and repeated inner designs refused, NESTED_INNER_DESIGN); default inner k-fold on the port's stream; NaN spectra for FittedImputer-first candidates, the gaps passed on to `innerSplits` (wave 9); no Metadata/SampleMetadata |
| `nextReferenceSample` | ported | medium | easy | JS `pw.nextReferenceSample` (igs, gsx, gsy, specimen groups); without groups the specimen ids are 0-based rows |
| `parameterGrid` | ported | medium | easy | JS `pw.parameterGrid`; at most 1000 combinations |
| `permutationTest` | partly ported | high | moderate | JS `pw.permutationTest` with a pipeline template (selector steps refitted per fold and shuffle) or a workflow function, exchangeability blocks, groups, supplied orders; MATLAB `mt19937ar` row orders (`randperm` as sorted `rand`: four published outputs up to n = 10 reproduced, MATLAB not run); one response; at most 100000 shuffles |
| `plsCVWorkflow` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `plsdaPathSearch` | partly ported | medium | easy | candidates x counts over fold ids, preprocessing refitted per fold, pooled or mean-fold, weights, ScoreTolerance, ErrorAction, refit; JS `pw.plsdaPathSearch`; scoring callbacks (explicit direction), `foldIds` and any `pw.makeSplits` design as `splits` (stratified, partial and repeated: testCounts, split predictions), `groups` check (GROUP_LEAKAGE), smoother candidates refitted on each split; selector and orthogonal-filter candidates refused (UNSUPPORTED_PIPELINE: PATworks' selectors refuse class labels), GroupCenter and FittedImputer candidates too (as before plsda()), and EISC without `constituentSpectra` and OPLEC (INVALID_STEP: they need a numeric response); no Metadata |
| `plsSelectionWorkflow` | ported | low | easy | JS `pw.plsSelectionWorkflow`; selectionStability fits it per subsample (PATworks' batched PLS1 route gives the same selections) |
| `randomSearch` | partly ported | low | easy | JS `pw.randomSearch` over gridSearch; the draw is on `mt19937ar` but not MATLAB's `randperm(n, k)`, so the candidates differ; `seed` is the draw's, `splitSeed` the folds'; NaN spectra and `allowNonconvergedEM` as in gridSearch (wave 9) |
| `reconstructScreenedPipeline` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `sampleParameters` | ported | low | easy | JS `pw.sampleParameters`, PATworks' draws on `mt19937ar` |
| `screeningPlan` | partly ported | medium | easy | JS `pw.screeningPlan` (rows to filter, concatenate, extend); several steps as one option with `pw.stepChain` (PATworks: a Pipeline of steps), labelled by its steps joined with "+"; random mode on `mt19937ar`, not `mrg32k3a` |
| `screenPLS` | partly ported | high | moderate | JS `pw.screenPLS`: plans or stages (`pw.stepChain` options), every statistic, Pareto front, sweet spot, both choose rules, 1se, weights, elite pool, refit; one response; fold-id designs (`foldIds` too), `groups` (venetian folds over whole groups by default, GROUP_LEAKAGE for given folds that split one); the dataset's groups sliced per fold for GroupCenter stage options; no repeated designs, Metadata, NJobs; random mode not PATworks' draw; no inspector or plots |
| `screenPLSDA` | not yet scheduled | medium | moderate |  |
| `selectAssayBatch` | ported | low | moderate | JS `pw.selectAssayBatch`; clusters 0-based |
| `selectionStability` | partly ported | medium | easy | JS `pw.selectionStability` with any selector, resamples, groups, bands, errorAction, `metadata` (to every call; its xAxis kept, the dataset's axis by default) and `sampleMetadata` (sliced to each subset); random subsets are not MATLAB's `randperm(n, k)` draws |
| `stepGrid` | ported | medium | easy | JS `pw.stepGrid` (factory or step name, `filter`), equivalent Savitzky-Golay filters dropped |

## validation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `assessMethodPerformance` | not planned for the browser | high | moderate | XL table surface. Do assessSpectralPrecision first. |
| `assessSpectralPrecision` | ported | high | moderate | JS `pw.assessSpectralPrecision` (study as columns or rows, ColumnMap, join on dataset ids; a fitted pipeline or coefficients as Model; ByMaterial, SpectralIntervals); bootstrap normals as the inverse CDF of mt19937ar `rand` (other draws than MATLAB's `randn`); no study file names, Samples table or plotSpectralPrecision |
| `challengeModel` | ported | high | easy | JS `pw.challengeModel` (any fitted pipeline or correction with predict; T² and Q alarms with the model's own calibration rows); noise from mt19937ar blocks instead of mrg32k3a substreams (other draws than PATworks); no Metadata |
| `compareChallenges` | ported | medium | easy | JS `pw.compareChallenges` |
| `propagateSpectralUncertainty` | ported | medium | easy | JS `pw.propagateSpectralUncertainty` (any model with predict); one mt19937ar stream instead of mrg32k3a substreams (other draws; independent of MaxBatchRows); no Metadata |
| `writeValidationReport / writeModelReport / writePairedModelReport / writeMethodPerformanceReport / writeSpectralPrecisionReport` | partly ported | low | easy | `writeSpectralPrecisionReport` and `writePairedModelReport` as content (JS `pw.writeSpectralPrecisionReport`: index.html, settings.json, the CSV tables; `pw.writePairedModelReport` (wave 8): comparison.html and the CSV tables with PATworks' column names; no PNG plots or .mat); `writeValidationReport` and `writeModelReport` not yet scheduled (crossValidate results without PATworks' FoldScores/Splits fields, model description and PNG diagnostics); `writeMethodPerformanceReport` not planned for the browser (its input, assessMethodPerformance, is not) |

## metrics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `accuracy / balancedAccuracy / confusionMatrix` | ported | medium | easy | SampleWeights, ClassOrder, numeric or text labels; JS `pw.accuracy`, `pw.balancedAccuracy`, `pw.confusionMatrix`, `pw.classificationScore` |
| `classificationReport` | ported | medium | easy | labels (not assigned included) and membership matrices; JS `pw.classificationReport` |
| `detectionPerformance` | ported | low | easy | JS `pw.detectionPerformance` (cohorts, specimens, no-calls, fixed or capped thresholds) |
| `evaluate / definition` | ported | core | easy | every regression metric, "rpd" and "rpdsep" included, with SampleWeights, scoring by group (pooled, equal-group, mean-group); one metric of a response matrix with its details (VectorAsSamples; Label, Denominator, ReferenceSD, PredictionError for the ratios) as `pw.evaluateMetric`; the classification metrics with SampleWeights and ClassOrder (JS `pw.evaluate` of class predictions, `pw.classificationScore`); definition complete, with the aliases "rpdc", "rpdcv", "rpdp" |
| `limitOfDetection` | ported | medium | easy | JS `pw.limitOfDetection` for fitted pls/pcr/mlr pipelines, every option (multiplier from alpha/beta, blanks, CV predictions, test set, legacy); one response; Metadata/BlankMetadata/TestMetadata have no counterpart: the datasets carry their rows' ids and groups, which is all the transform-time metadata a pipeline step of the port reads (the GroupCenter step, `pw.groupCenterStep`, reads the rows' groups; PATworks' XAxisInterpolator, LoadingSpaceStandardization, MetadataFunctionTransformer and ColumnTransformer are not pipeline steps here) |
| `matthewsCorrelation` | ported | medium | easy | Gorodkin's R_K, NaN when undefined, ClassMCC; JS `pw.matthewsCorrelation`, `pw.classificationScore` |
| `pairedClassifierComparison` | ported | low | easy | JS `pw.pairedClassifierComparison`: two tables of predictions, or two `crossValidate` results of `plsda()` with the dataset they ran on (`options.dataset` replaces SampleInfo; nestedValidate results not accepted) |
| `pairedModelComparison` | partly ported | high | easy | JS `pw.pairedModelComparison(dataset, a, b)` of crossValidate/nestedValidate results or predictions: summaries by specimen and batch, weights, cluster bootstrap on `mt19937ar` (PATworks' draws); one response; references from the dataset (both runs' references agree by construction); its report is `pw.writePairedModelReport`; no repeated or embargoed splits: `crossValidate({ splits })` results of designs that are not partitions (holdout, repeats, time windows) are refused (`PAIR_EVIDENCE` naming the design) |
| `randomizationTest` | ported | high | easy | exact and random sign patterns on MATLAB's `mt19937ar`, groups, loss, tail; several responses in Rust, one in JS `pw.randomizationTest` |
| `regressionStatistics` | ported | core | easy | all outputs, the RPD and ReferenceSD columns and the RPD interval row included; bootstrap on MATLAB's mt19937ar stream; replicates × responses × 9 at most 2^24 |
| `rpd` | ported | high | easy | JS `pw.rpd` (denominator "rmse" or "sep", weights, vectorAsSamples) with evaluate's details |
| `rmse / mse / mae / r2 / sep / slope / syx (via evaluate)` | ported | core | easy | with SampleWeights; matrices in Rust and through `pw.evaluateMetric`, one response in `pw.evaluate`; from PATworks' scale- and offset-stable moments (`agreementMoments`, Rust `agreement`) |
| `spectralDistance` | ported | medium | easy | JS `pw.spectralDistance`, all six methods |
| `trustworthiness` | not planned for the browser | low | easy | exploration only, O(n^2) or random. |

## featureSelection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `SRSelector` | partly ported | medium | easy | PLS1; JS `fitted.selectivityRatio()` on a `pls()` pipeline, and `pw.srSelector(fitted)` as a pipeline step (the model's regression vector, ratios of the rows reaching it; refused, FittedTemplate, as PATworks, by crossValidate of every pipeline kind, permutationTest, gridSearch, screenPLS (as a stage option), splitConformal and predictionEnsemble); no PLS2/PLS-DA |
| `VIPSelector` | partly ported | high | easy | PLS1; JS `fitted.vip()` on a `pls()` pipeline, and `pw.vipSelector(fitted)` as a pipeline step (the model's VIP; refused, FittedTemplate, as PATworks, by crossValidate of every pipeline kind, permutationTest, gridSearch, screenPLS (as a stage option), splitConformal and predictionEnsemble); no PLS2/PLS-DA |
| `CARSSelector` | partly ported | high | moderate | JS `pw.carsSelect`, `pw.carsSelector` (pipeline step; not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); seeded draws are not PATworks' (MATLAB's `randperm(n, k)` is not reproduced: same distributions, other subsets); fold-Gram engine not ported (exact fits) |
| `CovSelSelector` | ported | medium | easy | pipeline step `pw.covSelSelector` (the dataset's response), refitted per fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines, `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); `pw.covSel` for several responses |
| `FoldPLSSelector` | partly ported | high | easy | pipeline step `pw.foldPLSSelector`, refitted in every fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); vip, sr, coefficient, Threshold/TopK; PLS1 supporting model given as `supportModel: pls()`; no PLS-DA, RobustPLS/HuberPLS, `ModelFactory` |
| `IntervalPLSSelector` | partly ported | high | easy | pipeline step `pw.intervalPLSSelector` (forward, backward, single), refitted in every fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); `ModelOptions` takes `Scale` only; `components` as `Components` (a number is that count alone) |
| `MCUVESelector` | partly ported | medium | moderate | JS `pw.mcuveSelect`, `pw.mcuveSelector` (pipeline step; not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines (classifier pipelines give the steps class labels, which PATworks' selector refuses), `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); seeded draws are not PATworks' (as CARS); several responses in Rust only; batched PLS1 not ported (exact fits) |
| `RecursivePLSSelector` | ported | medium | easy | pipeline step `pw.recursivePLSSelector`, refitted per fold (not in `plsda()`, `simca()`, `knn()` or `discriminantAnalysis()` pipelines, `plsdaPathSearch`, `selectSamples`, the deletion refit or `batchMonitor`); `pw.recursivePLS` with the weight path |
| `SPASelector` | ported | medium | easy | JS `pw.spaSelect`, `pw.spaSelector` (pipeline step; as the other selector steps, not in `plsda()` pipelines, `plsdaPathSearch`, the deletion refit or `batchMonitor`) |

## outliers

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `DModX` | ported | high | easy | PCA, PLS, PLS2, PCR (with intercept); workset factor; JS `fitted.diagnostics()` |
| `HotellingT2` | ported | core | easy | prediction and calibration limits; PCA, PLS, PLS2, PCR (with intercept); page outlier panel |
| `Leverage` | ported | medium | easy | PCA, PLS, PLS2, PCR (with intercept) |
| `QResiduals` | ported | core | easy | Jackson-Mudholkar, Box chi-square and percentile limits, PATworks' eigenvalue cutoff; page outlier panel |
| `CooksDistance` | ported | high | easy | conditional and refit, Components, Threshold; MLR, PCR, PLS (one or more responses); JS `fitted.cooksDistance()` |
| `mccvOutlierMap` | ported | high | moderate | JS `pw.mccvOutlierMap` (a component count or a pipeline of preprocessing and pls/pcr/mlr; groups); splits from mt19937ar, not PATworks' mrg32k3a substreams (other splits for the same seed); no NJobs, Metadata or selector steps |
| `OneClassSVM` | not planned for the browser | low | hard | a large SMO port for low PAT value. T2/Q covers novelty detection. |
| `scoreEllipse` | ported | medium | easy | one or two components, points; JS `pw.scoreEllipse()`; curve may start at another point (eigenvector signs) |
| `StudentizedResiduals` | ported | high | easy | PLS, one or more responses; JS `fitted.studentizedResiduals()` |

## diagnostics

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `latentDiagnostics` | ported | high | easy | PCA, PLS, PCR (robust models not ported); JS `fitted.latentDiagnostics()`, raw `PcaModel.latentDiagnostics`; NaN in any cohort behind a leading FittedImputer, as PATworks |
| `modelContributions` | ported | high | easy | JS `fitted.modelContributions()` of pls() and pcr() (with intercept) pipelines, of `pw.pca()` models and of one class of a simca() pipeline (`{ class }`, ClassRequired / UnknownClass); a class given to a pls() or pcr() pipeline or a `pw.pca()` model is INVALID_OPTION with PATworks' ClassOption id |
| `plsInnerRelations` | partly ported | medium | easy | JS `fitted.plsInnerRelations()`, all four YScoreMode, every PLS Algorithm; PLS1 only (no several responses) |
| `regressionInfluence` | ported | high | easy | conditional and refit with RefitRows; MLR, PCR, PLS; no NJobs or metadata; JS `fitted.regressionInfluence()` |
| `sampleDiagnostics` | partly ported | core | easy | PLS, PCR, PLS-DA (class `response`, Class and PredictedClass columns) and KernelPLS (feature-space leverage, studentized residual); RobustPLS not ported (its model is not planned); ids instead of SampleID/Occurrence, no Unavailable tables; JS `fitted.sampleDiagnostics()` |
| `sampleDiagnosticsSupport` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `summarizeWorkflow` | partly ported | medium | easy | JS `pw.summarizeWorkflow(fitted, calibration, { test, crossValidation, groups, confidence })` of pls/pcr/mlr and plsda() pipelines: model (with PATworks' Algorithm), data, calibration / CV / test metrics with RPD from the shared metrics (RPDLabel, RPDDenominator, ReferenceSD, RPDPerOutput, NumSamples), the outlier triage of pls() from sampleDiagnostics (GroupCenter pipelines included: the rows' groups), the warnings and JSON text; no explained variance of PLS, no other estimators, no Metadata (the augmenter warning cannot arise: pipelines refuse augmenters) |

## monitoring

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `movingBlockSD` | ported | high | easy |  |
| `alignMeasurements` | ported | high | easy | JS `pw.alignMeasurements`; numbers or Dates as times, no durations |
| `BatchMonitor` | ported | high | easy | JS `pw.batchMonitor`, with a spectrum-by-spectrum stream; axis checked by equality (no FeatureSchema units) |
| `kalmanFilter` | ported | medium | easy | JS `pw.kalmanFilter`, `pw.kalmanStream`; F(dt), Q(dt) as JavaScript functions |
| `kalmanModel` | ported | medium | easy | JS `pw.kalmanModel` |
| `kernelTwoSampleTest` | ported | medium | easy | JS `pw.kernelTwoSampleTest`; permutation subsets drawn by a partial Fisher-Yates shuffle on mt19937ar (MATLAB's `randperm(s, n, k)` is unpublished): same null distribution, other draws |
| `replayReferenceRun` | partly ported | medium | easy | JS `pw.replayReferenceRun` (tables as rows or columns, numeric or Date clocks, 0-based rows, components and channels): every option but `SpectralWindow` above 1 (MATLAB's `smoothdata` LOESS, refused); the CLS library fit is its own least-squares projector; no `LibraryModel` object; `traceRunPrediction` not ported |
| `ResidualControlChart` | ported | high | easy | JS `pw.residualControlChart`, with a check-by-check stream |
| `traceRunPrediction` | not planned for the browser | low | easy | bookkeeping that is redundant in the port. |
| `variogram` | ported | medium | easy | JS `pw.variogram`, every option; one series per column |

## adaptation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `CanonicalCorrelationTransfer` | ported | medium | easy | `NumComponents`, `NumCanonical`, rank-deficiency warning; JS `pw.canonicalCorrelationTransfer()` (a transfer method); refuses a fit without the primary standards |
| `checkMetadataFunction` | ported | low | easy | JavaScript `pw.checkMetadataFunction`; the 13 chemotools reference cases |
| `DirectStandardization` | ported | high | easy | `BackgroundCorrection`; JS `pw.directStandardization().fit({ primary, secondary })`; refuses a fit without the primary standards (PATworks: identity) |
| `DynamicOrthogonalProjection` | ported | medium | easy | `KernelScale` or Silverman's rule; JS `pw.dynamicOrthogonalProjection().fit({ primary: calibration, secondary: new samples })` |
| `LoadingSpaceStandardization` | partly ported | medium | easy | JS `pw.loadingSpaceStandardization()`: every option but `TemperatureField` (temperatures passed per call); not a pipeline step, so not refitted inside cross-validation folds (a step needs per-row metadata, which a Dataset does not carry yet) |
| `MetadataFunctionTransformer` | partly ported | medium | easy | JavaScript `pw.metadataFunction` (your function, or the four helper names; `Validate`); not a pipeline step (a Dataset carries no per-row metadata yet) |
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
| `exportModel / exportBundle` | planned | high | moderate | new in 432f9a3: a fitted model as Python or Java source, with a manifest, probes and a verifier |
| `readMRSpectra` | ported | medium | easy | `pw.datasets.fromMRSpectra` (`web/mrspectra.js`): `{ name, bytes, json }` per file, MissingVariables; opened by the page with its sidecar and a reference table |
| `readOPUS` | ported | high | easy | `pw.datasets.fromOPUS` (`web/opus.js`): Block, SingleChannel, timestamps, every block and parameter section in `source`; opened by the page (the automatic block) with a reference table, handed to scripts as bytes |
| `readTable` | partly ported | core | easy | `pw.datasets.fromTable` (CSV/TSV/TXT text, `web/table.js`) and `pw.datasets.fromXLSX` (`.xlsx`/`.xlsm` workbooks, the workbook section of `web/table.js`, a named or numbered sheet): SpectraColumns, SampleIDColumn, MetadataColumns, Role and group columns, dates as ISO text, TRUE/FALSE-only spectrum and response columns refused (MATLAB logical). Missing: several ResponseColumns (one response per dataset; datasets with several responses are a cross-cutting change left for later); no MATLAB table input (no such thing in JS) or legacy `.xls` |

## detection

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `applyTargetDetection / scoreTargetTiles` | not planned for the browser | low | moderate | they apply a model of `iterativeTargetDetection`, which is not planned for the browser |
| `fitNetAnalyteSignal / applyNetAnalyteSignal` | ported | medium | easy | JS `pw.fitNetAnalyteSignal` (a plain-data model, axis recorded from datasets), `pw.applyNetAnalyteSignal` |
| `iterativeTargetDetection` | not planned for the browser | low | moderate | imaging, out of scope. SAM alone is trivial if wanted. |
| `spectralSimilarity` | not planned for the browser | medium | easy | imaging, out of scope. SAM alone is trivial if wanted. |
| `StreamingRX` | not planned for the browser | low | easy | imaging, out of scope. SAM alone is trivial if wanted. |
| `unmixSuccessiveProjection` | not planned for the browser | low | moderate | imaging, out of scope. SAM alone is trivial if wanted. |

## multiway

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `MLPCA` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `MultiwayPCA` | ported | medium | easy | `pw.multiwayPCA()`: PATworks' unfolding, centred full-SVD PCA, transform, inverseTransform, diagnostics; arrays in C order |
| `NPLS` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `PARAFAC` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |
| `Tucker` | not planned for the browser | low | moderate | fluorescence EEM or known-noise niches. |

## augmentation

| Capability | Status | Value | Browser | Note |
|---|---|---|---|---|
| `AddNoise` | ported | medium | easy | `pw.augmentation.addNoise`; Gaussian draws by the polar method (NumPy's legacy normals), not MATLAB's Ziggurat; exponential and Poisson noise are MATLAB's draws |
| `Augmenter (base) + RandomState + seedGlobalRandomState` | ported | low | moderate | MATLAB's mt19937ar stream (rand bit for bit), getState/setState, the draws; `pw.augmentation.augment()` stacks copies with ids; augmenters are not pipeline steps |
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
| `design` | not planned for the browser | low | moderate | not spectral calibration. |
| `designSpaceMC` | not planned for the browser | low | moderate | not spectral calibration. |
| `desirability / optimizeCandidates` | ported | low | easy | `pw.doe.desirability`, `pw.doe.optimizeCandidates` (constraint as a function of row objects) |
| `FactorSchema` | ported | low | easy | `pw.doe.factorSchema`: encode, decode, toStruct; tables as row objects or columns |
| `fitResponseSurface / ResponseSurfaceModel` | ported | low | moderate | `pw.doe.fitResponseSurface`, `predict` with mean and prediction intervals |
| `joinSpectra / planRunSheet / exportPlan` | ported | low | easy | `pw.doe.joinSpectra`, `pw.doe.planRunSheet`, `pw.doe.exportPlan` (CSV or JSON text; nothing written to disk) on plans the caller writes (design is not planned for the browser; fields design sets are filled in as it does without randomisation) |
| `modelMatrix / diagnostics` | ported | low | moderate | `pw.doe.modelMatrix`, `pw.doe.diagnostics` of a caller's plan { schema, physicalRuns, model, terms } |

## Steps a route refuses, and why

<!-- refusals: written by tools/check_contract.mjs --write -->

Refused pairs of a step and a route, from `web/contract.js`. "build" is `pw.pipeline(...)`; a pair it refuses is not listed again for the routes behind it. A name in brackets is an option of the step.

- augmenter: an augmenter is applied to the calibration data first, with pw.augmentation.augment
- fitted-model: the step holds a model fitted on all its rows, so held-out rows would have been seen
- labels: the step learns from a numeric response, and a classifier is fitted on class labels (or, for a selector, none is refitted there)
- no-response: the step learns from reference values, which the route does not have
- columns: the step changes the number of variables, or chooses them anew in every refit
- rows: the step reads the rows' groups or missing values, which do not reach it there
- features: the step's output is a table of features, not spectra
- chain: the route runs the start module's plain steps, and this one is fitted in the engine's chain

| Where | Steps | Before | Reason | In PATworks | Opens with |
|---|---|---|---|---|---|
| build | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization | plsda, simca, knn, discriminantAnalysis | labels | refused too | stays refused |
| build | SPASelector | plsda | labels | runs | A2 step 7 |
| build | VIPSelector, SRSelector | plsda, simca, knn, discriminantAnalysis | labels | runs | A2 step 7 |
| build | OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped) | knnRegression, cls, pacls, cls(library), pacls(library) | chain | runs | A2 step 7 |
| build | GroupCenter(within), FittedImputer | plsda, simca, knn, discriminantAnalysis, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | rows | runs | A3 |
| build | GroupCenter(centroid) | plsda | rows | runs | A3 |
| fit | RangeSelector, IndexSelector, SIMCADerivative, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector | cls(library), pacls(library) | columns | refused too | stays refused |
| fit, crossValidate, crossValidate(splits) | SpectralBandFeatures | any model it reaches | features | runs | A4 |
| crossValidate, crossValidate(splits), gridSearch, permutationTest, splitConformal, predictionEnsemble | RangeSelector, IndexSelector, SIMCADerivative, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector | cls(library), pacls(library) | columns | refused too | stays refused |
| crossValidate, crossValidate(splits), gridSearch, permutationTest, splitConformal, predictionEnsemble, deletionRefit | VIPSelector, SRSelector | pls, pcr, mlr, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | fitted-model | refused too | stays refused |
| gridSearch, permutationTest, splitConformal, predictionEnsemble | SpectralBandFeatures | pls, pcr, mlr, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | features | runs | A4 |
| bootstrapPLS | SpectralBandFeatures | pls | features | runs | A4 |
| bootstrapPLS | FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector | pls | columns | refused too | stays refused |
| bootstrapPLS | VIPSelector, SRSelector | pls | fitted-model | runs | stays refused |
| bootstrapPLS | GroupCenter(within), GroupCenter(centroid), FittedImputer | pls | rows | runs | A3 |
| bootstrapPCA | EISC, OPLEC, OSC, OPLSFilter, DirectOrthogonalization | its own model or none | no-response | refused too | stays refused |
| bootstrapPCA, plsdaPathSearch, screenPLS, selectSamples, fitSteps, multiBlockRegressor, domainInvariantPls | SpectralBandFeatures | its own model or none | features | runs | A4 |
| bootstrapPCA | FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector | its own model or none | columns | refused too | stays refused |
| bootstrapPCA, screenPLS, batchMonitor | VIPSelector, SRSelector | its own model or none | fitted-model | runs | stays refused |
| bootstrapPCA, plsdaPathSearch, intervalPLSSearch, multiIntervalPLSSearch, batchMonitor, fitSteps | GroupCenter(within), GroupCenter(centroid), FittedImputer | its own model or none | rows | runs | A3 |
| plsdaPathSearch | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector, OSC, OPLSFilter, DirectOrthogonalization | its own model or none | labels | refused too | stays refused |
| plsdaPathSearch | SPASelector | its own model or none | labels | runs | A2 step 7 |
| plsdaPathSearch, screenPLS | EPO, GLSW, GLSW(grouped) | its own model or none | chain | runs | A2 step 7 |
| screenPLS | CARSSelector(groups) | its own model or none | rows | runs | A2 step 7 |
| intervalPLSSearch, multiIntervalPLSSearch | RangeSelector, IndexSelector, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector | its own model or none | columns | refused too | stays refused |
| intervalPLSSearch, multiIntervalPLSSearch | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, EISC(constituents), OPLEC, OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped) | its own model or none | chain | runs | A2 step 8 |
| intervalPLSSearch, multiIntervalPLSSearch | SpectralBandFeatures | its own model or none | chain | refused too | stays refused |
| mccvOutlierMap | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, EISC(constituents), OPLEC, SpectralBandFeatures, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped) | pls, pcr, mlr | chain | runs | A2 step 8 |
| mccvOutlierMap | VIPSelector, SRSelector | pls, pcr, mlr | chain | refused too | stays refused |
| mccvOutlierMap | GroupCenter(within), GroupCenter(centroid), FittedImputer | pls, pcr, mlr | chain | runs | A3 |
| deletionRefit | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC(constituents), SpectralBandFeatures | any model it reaches | chain | runs | A2 step 8 |
| deletionRefit | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector | pls, pcr, mlr, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | chain | runs | A2 step 8 |
| deletionRefit | SPASelector | pls, pcr, mlr, simca, knn, discriminantAnalysis, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | chain | runs | A2 step 8 |
| deletionRefit | OSC, OPLSFilter, DirectOrthogonalization | pls, pcr, mlr, huberPls, kernelPls, lwpls, lssvm, sport | chain | runs | A2 step 8 |
| deletionRefit | EPO, GLSW, GLSW(grouped) | pls, pcr, mlr, plsda, simca, knn, discriminantAnalysis, huberPls, kernelPls, lwpls, lssvm, sport | chain | runs | A2 step 8 |
| deletionRefit | GroupCenter(within), FittedImputer | pls, pcr, mlr | rows | runs | A3 |
| deletionRefit | GroupCenter(centroid) | pls, pcr, mlr, simca, knn, discriminantAnalysis, knnRegression, cls, pacls, cls(library), pacls(library), huberPls, kernelPls, lwpls, lssvm, sport | rows | runs | A3 |
| batchMonitor | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC(constituents), SpectralBandFeatures, SPASelector, EPO, GLSW, GLSW(grouped) | its own model or none | chain | runs | A2 step 8 |
| batchMonitor, selectSamples, fitSteps | EISC, OPLEC, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector, OSC, OPLSFilter, DirectOrthogonalization | its own model or none | no-response | refused too | stays refused |
| preprocess | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC(constituents), SpectralBandFeatures, SPASelector, EPO, GLSW, GLSW(grouped) | its own model or none | chain | runs | stays refused |
| preprocess | EISC, OPLEC, OSC, OPLSFilter, DirectOrthogonalization | its own model or none | chain | refused too | stays refused |
| preprocess | FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, CovSelSelector, RecursivePLSSelector | its own model or none | no-response | refused too | stays refused |
| preprocess | VIPSelector, SRSelector | its own model or none | no-response | runs | stays refused |
| fitSteps | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC(constituents), SPASelector, VIPSelector, SRSelector, EPO, GLSW, GLSW(grouped) | its own model or none | chain | runs | A2 step 7 |
| sportView, normalizationReport | SplineBaseline, IModPolyBaseline, SNIPBaseline, TopHatBaseline, GaussianSmoother, LOWESSSmoother, PSplineSmoother, ModifiedSincFilter, WaveletDenoiser, SIMCADerivative, EISC, EISC(constituents), OPLEC, SpectralBandFeatures, FoldPLSSelector, IntervalPLSSelector, CARSSelector, CARSSelector(groups), MCUVESelector, SPASelector, CovSelSelector, RecursivePLSSelector, VIPSelector, SRSelector, OSC, OPLSFilter, DirectOrthogonalization, EPO, GLSW, GLSW(grouped), GroupCenter(within), GroupCenter(centroid), FittedImputer | its own model or none | chain | runs | stays refused |
| multiBlockRegressor | CARSSelector(groups), GLSW(grouped), GroupCenter(within), GroupCenter(centroid) | its own model or none | rows | runs | A5 |
| domainInvariantPls | GroupCenter(within) | its own model or none | rows | runs | A5 |

<!-- end of refusals -->

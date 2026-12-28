//! Chemometric kernels ported from PATworks (MATLAB) to dependency-free Rust.
//!
//! Conventions follow PATworks: samples in rows, variables in columns. Indices
//! are 0-based here (PATworks is 1-based); fold ids are 0-based too.
//!
//! | Module    | PATworks source                                             |
//! |-----------|-------------------------------------------------------------|
//! | [`snv`](mod@snv) | `+patworks/+preprocessing/SNV.m`                            |
//! | [`pls`]   | `+patworks/+regression/PLS.m`, `+internal/fitIKPLS.m`       |
//! | [`pls2`]  | `PLS.m` for q >= 1 responses, all four algorithms           |
//! | [`pca`]   | `+patworks/+decomposition/PCA.m` (Solver="full")            |
//! | [`splits`]| `+patworks/+modelSelection/makeSplits.m`                    |
//! | [`split_designs`] | every `makeSplits.m` design (Groups, Labels, FoldIDs, holdout, time), MATLAB's stream |
//! | [`selection`]| `+patworks/+modelSelection/selectSamples.m`              |
//! | [`cv`]    | `plsPathSearch` with `Aggregation="pooled"` (PLS1, PCR, MLR) |
//! | [`agreement`]| `+metrics/+internal/agreementMoments.m`                |
//! | [`metrics`]| `+patworks/+metrics/{evaluate,definition,rpd}.m` (regression) |
//! | [`regression_statistics`]| `+patworks/+metrics/regressionStatistics.m` |
//! | [`mt19937`]| MATLAB's `RandStream('mt19937ar')` (`rand`, `randi`)       |
//! | [`feature_selection`]| `+patworks/+featureSelection/{VIPSelector,SRSelector}.m` |
//! | [`pcr`]   | `+patworks/+regression/PCR.m` (one response)                |
//! | [`mlr`]   | `+patworks/+regression/MLR.m`, `+internal/linearSolve.m`    |
//! | [`linear`]| `+patworks/+regression/+internal/LinearRegressor.m`         |
//! | [`preprocess`]| `+patworks/+preprocessing` (27 steps)                   |
//! | [`baselines`]| AsLS, ArPLS, AirPLS, Whittaker, EMSC, RNV, rubber band, Hampel kernels |
//! | [`banded`]| Whittaker system: banded `L D L'` and pivoted LU (`solveWhittaker`, `bandedSelectedInverse`) |
//! | [`pipeline`]| the transformer part of `patworks.Pipeline`               |
//! | [`outliers`]| `patworks.outliers.{HotellingT2,QResiduals,DModX,Leverage}` |
//! | [`influence`]| `patworks.diagnostics.regressionInfluence`, `outliers.CooksDistance` |
//! | [`sample_diagnostics`]| `diagnostics.sampleDiagnostics`, `outliers.StudentizedResiduals` |
//! | [`latent_diagnostics`]| `diagnostics.latentDiagnostics`, `outliers.scoreEllipse` |
//! | [`specfun`]| `+outliers/+internal` quantiles (F, chi-square, beta)      |
//! | [`mixture`]| `+regression/{CLS,PACLS}.m`, `+decomposition/MCR.m`, `mixtureBlock`, `mixtureStepwise` |
//! | [`mbsd`]  | `patworks.monitoring.movingBlockSD`                         |
//! | [`transfer`]| `patworks.adaptation.{DirectStandardization,PiecewiseDirectStandardization,SpectralSpaceTransform}` |
//! | [`interpolate`]| `patworks.adaptation.XAxisInterpolator`                |
//! | [`search`]| `gridSearch`'s cross-validations, `crossValidate` scoring    |
//! | [`permutation`]| `permutationTest` row orders, `metrics.randomizationTest` |
//! | [`missing`] | `+internal/{missingStart,missingScores,covarianceFactor}.m` |
//! | [`em`]    | the `MissingX="em"` loop of PCA, PLS and PLSDA, `emNotConvergedMessage.m` |
//! | [`pls_missing`] | `MissingX` and `StoreCovariance` of PLS and PLSDA    |
//! | [`plsda`] | `+patworks/+classification/PLSDA.m`                         |
//! | [`plsda_search`] | `+patworks/+modelSelection/plsdaPathSearch.m`        |
//! | [`class_metrics`] | `+patworks/+metrics` classification metrics and report |
//! | [`simca`] | `+patworks/+classification/SIMCA.m`                        |
//! | [`knn`]   | `+classification/KNN.m`, `+regression/KNN.m`, `internal/neighbor{Space,Search}.m` |
//! | [`discriminant`] | `+classification/DiscriminantAnalysis.m`, `internal/shrinkCovariance.m` |
//! | [`bias_correction`] | `+regression/{BiasCorrectedRegressor,correctBias}.m` |
//! | [`fold_pls_selector`] | `+featureSelection/FoldPLSSelector.m` (PLS, PLS-DA) |
//! | [`interval_pls`] | `+modelSelection/{intervalPLSSearch,multiIntervalPLSSearch,intervalSteps}.m`, `IntervalPLSSelector.m` |
//! | [`supervised_pipeline`] | `Pipeline` with FoldPLSSelector / IntervalPLSSelector steps and orthogonal filters |
//! | [`orthogonal`] | `+preprocessing/{OSC,OPLSFilter,DirectOrthogonalization,EPO,GLSW}.m` |
//! | [`batch_monitor`] | `patworks.monitoring.BatchMonitor`                  |
//! | [`control_chart`] | `patworks.monitoring.ResidualControlChart`          |
//! | [`kalman`] | `patworks.monitoring.{kalmanFilter,kalmanModel}`           |
//! | [`align`] | `patworks.monitoring.alignMeasurements`                     |
//! | [`conformal`] | `+regression/SplitConformalRegressor.m` (hold-out, scores, quantile) |
//! | [`lod`]   | `+metrics/limitOfDetection.m` (PLS1, PCR, MLR)              |
//! | [`paired_comparison`] | `+metrics/pairedModelComparison.m` (summaries, cluster bootstrap) |
//! | [`bootstrap`] | `+modelSelection/{bootstrapPLS,bootstrapPCA}.m`, `+internal/runLatentBootstrap.m` |
//! | [`smoothers`] | `+preprocessing` baselines, smoothers, SIMCADerivative, EISC, OPLEC, SpectralBandFeatures |
//! | [`background_fit`], [`beads`], [`vsn`] | `+preprocessing/{BackgroundFit,BEADS,VSN}.m`, `+internal/beads{PCG,Filter}.m`, `+internal/*VariableSorting.m`, steps of [`smoothers`] |
//! | [`regressors`] | HuberPLS, KernelPLS, LocallyWeightedPLS, LSSVM, SBC, SPORT, DomainInvariantPLS |
//! | [`robust`] | `+decomposition/RobustPCA.m` and `+regression/RobustPLS.m` with `+internal/+robust` (ROBPCA, FAST-MCD, RSIMPLS), and their part of `sampleDiagnostics` and `latentDiagnostics` |
//! | [`augment`] | `+patworks/+augmentation` (seven augmenters, `internal.RandomState`) |
//! | [`multiway`] | `+patworks/+multiway/MultiwayPCA.m`                      |
//! | [`doe`]   | `+patworks/+doe/{modelMatrix,diagnostics,ResponseSurfaceModel,desirability,asca}.m` |
//! | [`design`](mod@design) | `+patworks/+doe/design.m` (seven design families, run order) |
//! | [`d_optimal`] | D-optimal row exchange, in place of the Statistics Toolbox's `candexch` |
//! | [`design_space`](mod@design_space) | `+patworks/+doe/designSpaceMC.m`          |
//! | [`sort`]  | the crate's only sorts: one shared copy each in WebAssembly   |
//! | [`variable_selection`] | `+featureSelection/{CARSSelector,MCUVESelector,SPASelector}.m` |
//! | [`covsel`] | `+featureSelection/CovSelSelector.m` (selection workflows)  |
//! | [`recursive_pls`] | `+featureSelection/RecursivePLSSelector.m`           |
//! | [`acquisition`] | `+modelSelection/{nextReferenceSample,selectAssayBatch}.m` |
//! | [`sampling`] | `sampleParameters`; draws of `randomSearch`, `selectionStability` |
//! | [`stability`] | `+modelSelection/selectionStability.m` summaries         |
//! | [`screening`] | `+modelSelection/screenPLS.m` (`runScreen`, `evaluateScreeningUnit`) |
//! | [`challenge`] | `+patworks/+validation/{challengeModel,compareChallenges}.m` |
//! | [`spectral_distance`] | `+patworks/+metrics/spectralDistance.m`          |
//! | [`detection`] | `+patworks/+metrics/detectionPerformance.m`             |
//! | [`classifier_comparison`] | `+patworks/+metrics/pairedClassifierComparison.m` |
//! | [`contributions`] | `+patworks/+diagnostics/{modelContributions,plsInnerRelations}.m` |
//! | [`mccv_outliers`] | `+patworks/+outliers/mccvOutlierMap.m`              |
//! | [`erfc`](mod@erfc) | MATLAB `erfc`                                       |
//! | [`spectral_precision`] | `+patworks/+validation/assessSpectralPrecision.m` (validation group, part 2) |
//! | [`uncertainty_propagation`] | `+patworks/+validation/propagateSpectralUncertainty.m` (validation group, part 2) |
//! | [`transfer_projection`] | `adaptation.{TransferOrthogonalProjection,DynamicOrthogonalProjection,CanonicalCorrelationTransfer}` |
//! | [`lss`] | `adaptation.LoadingSpaceStandardization`                       |
//! | [`registration`] | `adaptation.{SpectralRegistration,PiecewiseSpectralRegistration}` |
//! | [`variogram`](mod@variogram) | `monitoring.variogram`                     |
//! | [`kernel_two_sample`] | `monitoring.kernelTwoSampleTest`                  |
//! | [`net_analyte`] | `detection.{fitNetAnalyteSignal,applyNetAnalyteSignal}`   |
//! | [`reference_run`] | `monitoring.replayReferenceRun`, `monitoring.internal.referenceScores` |
//! | [`cosmic_rays`] | `+preprocessing/removeCosmicRays.m`, one group of scans at a time |
//! | [`detector_noise`] | `+preprocessing/estimateDetectorNoise.m`           |
//! | [`compose`], [`layout`] | `+patworks/+compose/{ColumnTransformer,FeatureUnion}.m` as chain steps |
//! | [`pca_step`] | `+patworks/+decomposition/PCA.m` as a chain step |
//! | [`prep_completions`] | `inverseTransform` of the scalers; GroupCenter, FittedImputer, VIPSelector, SRSelector as chain steps |

pub mod acquisition;
pub mod agreement;
pub mod align;
pub mod augment;
pub mod background_fit;
pub mod banded;
pub mod baselines;
pub mod batch_monitor;
pub mod beads;
pub mod bias_correction;
pub mod bootstrap;
pub mod challenge;
pub mod class_metrics;
pub mod classifier_comparison;
pub(crate) mod columns;
pub mod compose;
pub mod conformal;
pub mod contributions;
pub mod control_chart;
pub mod cosmic_rays;
pub mod covsel;
pub mod cv;
pub mod d_optimal;
pub mod design;
pub mod design_space;
pub mod detection;
pub mod detector_noise;
pub mod discriminant;
pub mod doe;
pub mod em;
pub mod erfc;
pub mod error;
pub mod export_model;
pub mod feature_selection;
pub mod fitted_scalers;
pub mod fold_pls_selector;
pub mod influence;
pub mod interpolate;
pub mod interval_pls;
pub mod json;
pub mod kalman;
pub mod kernel_two_sample;
pub mod knn;
pub mod krylov;
pub mod latent_diagnostics;
pub mod layout;
pub mod linear;
pub mod lod;
pub mod lss;
pub mod lstsq;
pub mod matrix;
pub mod mbsd;
pub mod mccv_outliers;
pub mod metrics;
pub mod missing;
pub mod mixture;
pub mod mlr;
pub mod model_completions;
pub mod mt19937;
pub mod multiway;
pub mod net_analyte;
pub mod orthogonal;
pub mod outliers;
pub mod paired_comparison;
pub mod pca;
pub mod pca_model;
pub mod pca_step;
pub mod pcr;
pub mod permutation;
pub mod pipeline;
pub mod pls;
pub mod pls2;
pub(crate) mod pls2_algorithms;
pub mod pls_algorithms;
pub mod pls_missing;
pub mod plsda;
pub mod plsda_search;
pub mod prep_completions;
pub mod preprocess;
pub mod recursive_pls;
pub mod reference_run;
pub mod registration;
pub mod regression_statistics;
pub mod regressors;
pub mod robust;
pub mod sample_diagnostics;
pub mod sampling;
pub mod screening;
pub mod search;
pub mod selection;
pub mod simca;
pub mod smoothers;
pub mod snv;
pub mod sort;
pub mod specfun;
pub mod spectral_distance;
pub mod spectral_precision;
pub mod split_designs;
pub mod splits;
pub mod stability;
pub mod supervised_pipeline;
pub mod svd;
pub mod svm;
pub mod topsvd;
pub mod transfer;
pub mod transfer_projection;
pub mod uncertainty_propagation;
pub mod variable_selection;
pub mod variogram;
pub mod vsn;

// The later families (docs/ADDING_A_FAMILY.md): their modules, each under the
// line of its family, so that families made at the same time do not meet in
// the same lines. (Nothing after the `;`: source_id.rs reads the line. The
// table above has no row for them: the head of each file says what it ports.)

// ---- envelope
pub mod predictor_envelope;

// ---- robust

// ---- explain
pub mod explain;

// ---- impute
pub mod pca_imputer;

// ---- svm

// ---- projection
pub mod kernel_pca;
pub mod rotation;
pub mod sparse_pca;

// ---- maps
pub mod embedding;
pub mod tsne;
pub mod umap;

// ---- multiway
pub mod mlpca;
pub mod npls;
pub mod parafac;
pub mod tensor;
pub mod tucker;

// ---- imaging
pub mod spectral_similarity;
pub mod streaming_rx;
pub mod target_detection;
pub mod unmixing;

// ---- trees
pub mod trees;

// ---- regression
pub mod bayesian_cls;
pub mod consistency;
pub mod gaussian_process;
pub mod paired_barlow;

// ---- performance
pub mod method_performance;

pub use cv::{cross_validate, cross_validate_pls, CvModel, CvResult};
pub use error::{Error, Result};
pub use feature_selection::{FeatureSelection, SrSelector, VipSelector};
pub use linear::RegressionOptions;
pub use matrix::Mat;
pub use mlr::Mlr;
pub use pca::{Pca, Solver as PcaSolver};
pub use pcr::Pcr;
pub use pls::Pls;
pub use pls2::{Pls2, Pls2Options};
pub use regression_statistics::{
    regression_statistics, RegressionStatistics, RegressionStatisticsOptions,
};
pub use selection::{select_samples, Selection, SelectionMethod, SelectionOptions};
pub use snv::snv;
pub use splits::{make_fold_ids, SplitMethod};

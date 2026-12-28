//! Bootstrap confidence intervals for PLS and PCA:
//! `+patworks/+modelSelection/bootstrapPLS.m`, `bootstrapPCA.m` and their
//! machinery, `+internal/runLatentBootstrap.m`, `bootstrapReplicateTask.m`,
//! `fitBootstrapModel.m`, `alignLatentFactors.m` and
//! `jackknifePlusRanks.m`.
//!
//! The model (a preprocessing chain, then PLS or PCA) is refitted on
//! `B` resampled calibration sets; every replicate's latent vectors are
//! aligned to the full model's (sign and order, optionally a Procrustes
//! rotation); per element of each quantity (regression coefficients, VIP,
//! X loadings, X weights, scores) the replicates give pointwise intervals
//! (percentile, basic, bias-corrected, or BCa with a delete-one-unit
//! jackknife for the acceleration, Efron 1987), quantiles of Hyndman and
//! Fan's type 7, and sup-t simultaneous bands per component (Montiel Olea
//! and Plagborg-Moller 2019). PLS also gives out-of-bag predictions and
//! jackknife+-after-bootstrap intervals for new spectra (Kim, Xu and
//! Barber 2020).
//!
//! PLS takes one response or several together ([`run_latent_bootstrap_several`]):
//! coefficients and VIP then have a column for each (its VIP by the formula of
//! one response, `SSY_ak = q_ak^2 t_a't_a`, not the pooled one of VIPSelector),
//! loadings, weights and scores are common to all, and out-of-bag predictions
//! and query intervals are of each response by itself. The refits use the
//! template's algorithm.
//!
//! Resampling: rows ("samples"), whole groups ("groups"), circular blocks
//! of consecutive rows ("moving-block"), or the wild bootstrap of the
//! responses with Rademacher or Mammen multipliers (one per row, or per
//! group).
//!
//! Random numbers: PATworks draws replicate `b` from substream `b` of
//! `RandStream('mrg32k3a', 'Seed', s)`. This port has no MRG32k3a: it
//! draws every replicate in turn from one MATLAB `mt19937ar` stream seeded
//! with `s` (`randi` as `ceil(imax * rand)`, `rand` as `genrand_res53`), so
//! the same seed gives other resamples than PATworks; the intervals have
//! the same definition and the same distribution.
//!
//! The batched PLS1 engine PATworks uses for plain PLS1 templates is equal
//! to refitting "to round-off"; this port refits every replicate.

use crate::error::{Error, Result};
use crate::layout::State;
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::pca::{Pca, Solver};
use crate::pipeline::{FittedPreprocessing, Preprocessing};
use crate::pls::Pls;
use crate::pls2::{Algorithm, Pls2, Pls2Options};
use crate::pls_algorithms::{fit_pls, PlsAlgorithm};
use crate::specfun::{beta_inc_inv, gamma_inc, norm_ppf};
use crate::supervised_pipeline::{pick_groups, Chain, ChainItem, FittedChain, Leading};
use crate::prep_completions::PrepStep;
use crate::svd::svd_econ;

// ------------------------------------------------------------------ options

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Pls,
    Pca,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntervalMethod {
    Bca,
    Bc,
    Percentile,
    Basic,
}

impl IntervalMethod {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "bca" => Ok(Self::Bca),
            "bc" => Ok(Self::Bc),
            "percentile" => Ok(Self::Percentile),
            "basic" => Ok(Self::Basic),
            _ => Err(member(
                "Method",
                "\"bca\", \"bc\", \"percentile\" or \"basic\"",
            )),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Bca => "bca",
            Self::Bc => "bc",
            Self::Percentile => "percentile",
            Self::Basic => "basic",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resample {
    Samples,
    Groups,
    MovingBlock,
    WildRademacher,
    WildMammen,
}

impl Resample {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "samples" => Ok(Self::Samples),
            "groups" => Ok(Self::Groups),
            "moving-block" => Ok(Self::MovingBlock),
            "wild-rademacher" => Ok(Self::WildRademacher),
            "wild-mammen" => Ok(Self::WildMammen),
            _ => Err(member(
                "Resample",
                "\"samples\", \"groups\", \"moving-block\", \"wild-rademacher\" or \"wild-mammen\"",
            )),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Samples => "samples",
            Self::Groups => "groups",
            Self::MovingBlock => "moving-block",
            Self::WildRademacher => "wild-rademacher",
            Self::WildMammen => "wild-mammen",
        }
    }
    fn is_wild(self) -> bool {
        matches!(self, Self::WildRademacher | Self::WildMammen)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Alignment {
    Correlation,
    Procrustes,
    None,
}

impl Alignment {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "correlation" => Ok(Self::Correlation),
            "procrustes" => Ok(Self::Procrustes),
            "none" => Ok(Self::None),
            _ => Err(member(
                "Alignment",
                "\"correlation\", \"procrustes\" or \"none\"",
            )),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Correlation => "correlation",
            Self::Procrustes => "procrustes",
            Self::None => "none",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProcrustesMode {
    Scores,
    Loadings,
    Both,
}

impl ProcrustesMode {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "scores" => Ok(Self::Scores),
            "loadings" => Ok(Self::Loadings),
            "both" => Ok(Self::Both),
            _ => Err(member(
                "ProcrustesMode",
                "\"scores\", \"loadings\" or \"both\"",
            )),
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Scores => "scores",
            Self::Loadings => "loadings",
            Self::Both => "both",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Jackknife {
    On,
    Off,
    Auto,
}

impl Jackknife {
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "on" => Ok(Self::On),
            "off" => Ok(Self::Off),
            "auto" => Ok(Self::Auto),
            _ => Err(member("Jackknife", "\"on\", \"off\" or \"auto\"")),
        }
    }
}

/// A bootstrapped quantity.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quantity {
    Loadings,
    Weights,
    Reg,
    Vip,
    Scores,
}

impl Quantity {
    /// PATworks' names, any case; "regressioncoefficients" is "reg".
    pub fn parse(name: &str) -> Result<Self> {
        match name.to_ascii_lowercase().as_str() {
            "loadings" => Ok(Self::Loadings),
            "weights" => Ok(Self::Weights),
            "reg" | "regressioncoefficients" => Ok(Self::Reg),
            "vip" => Ok(Self::Vip),
            "scores" => Ok(Self::Scores),
            _ => Err(quantities()),
        }
    }
    /// The result field (PATworks' name).
    pub fn field(self) -> &'static str {
        match self {
            Self::Loadings => "Loadings",
            Self::Weights => "Weights",
            Self::Reg => "RegressionCoefficients",
            Self::Vip => "VIP",
            Self::Scores => "Scores",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Loadings => "loadings",
            Self::Weights => "weights",
            Self::Reg => "reg",
            Self::Vip => "vip",
            Self::Scores => "scores",
        }
    }
}

fn member(option: &str, allowed: &str) -> Error {
    Error::new(
        "MATLAB:validators:mustBeMember",
        format!("{option} must be {allowed}."),
    )
}

fn quantities() -> Error {
    Error::new(
        "patworks:modelSelection:Quantities",
        "A requested quantity is unavailable for this model type.",
    )
}

#[derive(Clone, Debug)]
pub struct BootstrapOptions {
    pub num_bootstraps: usize,
    pub confidence: f64,
    pub method: IntervalMethod,
    pub resample: Resample,
    /// One label code per row (0-based, in sorted order of the labels, as
    /// MATLAB's `unique(groups)` codes them), for "groups" or wild.
    pub groups: Option<Vec<usize>>,
    pub block_length: Option<usize>,
    /// New spectra (raw, as X) for jackknife+-after-bootstrap intervals.
    pub query_x: Option<Mat>,
    /// The group code of each row of `query_x`, in the coding of the chain's
    /// groups (GroupCenter within groups); a code absent there is unseen.
    pub query_groups: Option<Vec<usize>>,
    /// `None`: the default ("loadings", "weights", "reg", "vip" for PLS;
    /// "loadings", "scores" for PCA).
    pub quantities: Option<Vec<Quantity>>,
    pub alignment: Alignment,
    pub procrustes_mode: ProcrustesMode,
    pub allow_reflection: bool,
    pub jackknife: Jackknife,
    pub keep_bootstraps: bool,
    pub seed: u32,
    pub max_memory_mb: f64,
    /// What the process can address at most (MB), beyond PATworks'
    /// MaxMemoryMB estimate: the estimate plus the per-replicate records
    /// must fit. `None` natively; the WebAssembly binding sets wasm32's.
    pub address_limit_mb: Option<f64>,
    /// PCA only (PLS: 0).
    pub extra_components: usize,
}

impl Default for BootstrapOptions {
    fn default() -> Self {
        BootstrapOptions {
            num_bootstraps: 500,
            confidence: 0.95,
            method: IntervalMethod::Bca,
            resample: Resample::Samples,
            groups: None,
            block_length: None,
            query_x: None,
            query_groups: None,
            quantities: None,
            alignment: Alignment::Correlation,
            procrustes_mode: ProcrustesMode::Both,
            allow_reflection: true,
            jackknife: Jackknife::Auto,
            keep_bootstraps: false,
            seed: 0,
            max_memory_mb: 512.0,
            address_limit_mb: None,
            extra_components: 1,
        }
    }
}

/// The template: a preprocessing chain, then PLS (`scale`: autoscaled) or PCA
/// with `components`.
#[derive(Clone, Debug)]
pub struct Template {
    pub kind: Kind,
    pub preprocessing: Preprocessing,
    pub components: usize,
    pub scale: bool,
    /// Of the PLS; not read for a PCA.
    pub algorithm: PlsAlgorithm,
}

// ------------------------------------------------------------------ result

/// The summary of one quantity: every array has `rows x cols` elements,
/// row-major (PATworks' shape: variables by components, or by response).
#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    pub rows: usize,
    pub cols: usize,
    pub original: Vec<f64>,
    pub mean: Vec<f64>,
    pub standard_deviation: Vec<f64>,
    pub bias: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    pub simultaneous_lower: Vec<f64>,
    pub simultaneous_upper: Vec<f64>,
    /// One per column.
    pub simultaneous_critical_value: Vec<f64>,
    pub bias_correction: Vec<f64>,
    pub acceleration: Vec<f64>,
    pub valid_counts: Vec<f64>,
    pub jackknife_counts: Vec<f64>,
    pub lower_probability: Vec<f64>,
    pub upper_probability: Vec<f64>,
    pub bias_correction_clipped: Vec<bool>,
    pub degenerate_jackknife: Vec<bool>,
    pub insufficient_jackknife: Vec<bool>,
    pub singular_bca_correction: Vec<bool>,
    /// KeepBootstraps: replicate-major, `count x rows x cols`.
    pub bootstraps: Option<(usize, Vec<f64>)>,
    /// KeepBootstraps: `J x rows x cols`.
    pub jackknife_estimates: Option<(usize, Vec<f64>)>,
}

/// Per-replicate diagnostics (`collectDiagnostics`).
#[derive(Clone, Debug, PartialEq)]
pub struct ReplicateDiagnostics {
    pub success: bool,
    pub error_identifier: String,
    pub message: String,
    pub correlations_before: Vec<f64>,
    pub correlations_after: Vec<f64>,
    pub rotation_magnitude: f64,
    pub components_available: f64,
    pub reflection: bool,
    pub rotation_determinant: f64,
    pub alignment_objective_before: f64,
    pub alignment_objective_after: f64,
}

/// Row-major, a row per sample and a column per response; `counts` one per
/// sample.
#[derive(Clone, Debug, PartialEq)]
pub struct OobPrediction {
    pub mean: Vec<f64>,
    pub median: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    pub residuals: Vec<f64>,
    pub counts: Vec<usize>,
    /// The mean over the responses.
    pub rmse: f64,
    pub rmse_per_response: Vec<f64>,
}

/// Row-major, a row per query spectrum and a column per response.
#[derive(Clone, Debug, PartialEq)]
pub struct QueryPrediction {
    pub nominal: Vec<f64>,
    pub bootstrap_mean: Vec<f64>,
    pub lower: Vec<f64>,
    pub upper: Vec<f64>,
    pub confidence: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ScoreExtras {
    pub inclusion_replicate_counts: Vec<usize>,
    pub global_lower: Vec<f64>,
    pub global_upper: Vec<f64>,
    pub global_counts: Vec<f64>,
    pub asymptotic_lower: Vec<f64>,
    pub asymptotic_upper: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BootstrapResult {
    pub kind: Kind,
    pub num_components: usize,
    pub num_bootstraps: usize,
    pub num_valid: usize,
    pub num_failed: usize,
    pub confidence: f64,
    pub requested_method: IntervalMethod,
    pub method: IntervalMethod,
    pub method_fallback: &'static str,
    pub resample: Resample,
    pub num_groups: usize,
    pub block_length: Option<usize>,
    pub seed: u32,
    /// Rows of each replicate (0-based, with repeats).
    pub resample_indices: Vec<Vec<usize>>,
    pub alignment: Alignment,
    pub procrustes_mode: ProcrustesMode,
    pub allow_reflection: bool,
    pub extra_components: usize,
    pub quantities: Vec<Quantity>,
    /// Columns of the input that reach the model (0-based); empty when the
    /// model is on computed features.
    pub kept_columns: Vec<usize>,
    /// The names of the features the model is on, after band features or a
    /// composite.
    pub feature_names: Option<Vec<String>>,
    pub jackknife_used: bool,
    pub jackknife_num_fits: usize,
    pub jackknife_num_failed: usize,
    pub jackknife_indices: Vec<Vec<usize>>,
    pub diagnostics: Vec<ReplicateDiagnostics>,
    pub variance_explained: Vec<f64>,
    pub blocks: Vec<(Quantity, Block)>,
    pub score_extras: Option<ScoreExtras>,
    pub oob: Option<OobPrediction>,
    pub query: Option<QueryPrediction>,
    pub warnings: Vec<String>,
    pub estimated_array_mib: f64,
}

// ------------------------------------------------------------------ fits

/// The latent quantities of one fit (`fitBootstrapModel`), in fitted
/// feature units.
#[derive(Clone, Debug)]
struct Values {
    loadings: Mat,
    weights: Option<Mat>,
    scores: Mat,
    /// Variables by responses, as `vip`.
    coef: Mat,
    vip: Mat,
    variance_explained: Vec<f64>,
}

enum LatentModel {
    Pls(Pls),
    Several(Pls2),
    Pca,
}

struct FittedModel {
    preprocessing: FittedRest,
    model: LatentModel,
}

/// The steps refitted per replicate: plain preprocessing, or (wave 8) a
/// chain with orthogonal filters or smoothers, fitted with the replicate's
/// responses and the group codes of its rows (GLSW `Mode="grouped"`,
/// GroupCenter).
enum Rest {
    Plain(Preprocessing),
    Chain {
        chain: Chain,
        groups: Option<Vec<usize>>,
    },
}

enum FittedRest {
    Plain(FittedPreprocessing),
    Chain(FittedChain),
}

impl FittedRest {
    fn transform(&self, x: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        match self {
            FittedRest::Plain(f) => f.transform(x),
            FittedRest::Chain(f) => f.transform_grouped(x, groups),
        }
    }

    /// The columns that reach the model; `None` for computed features.
    fn kept(&self) -> Option<&[usize]> {
        match self {
            FittedRest::Plain(f) => Some(&f.kept),
            FittedRest::Chain(f) => f.layout.columns.as_deref(),
        }
    }

    fn feature_names(&self) -> Option<Vec<String>> {
        match self {
            FittedRest::Plain(_) => None,
            FittedRest::Chain(f) => f.layout.names.clone(),
        }
    }
}

impl FittedModel {
    /// A row per row of `x_prefixed` and a column per response. `groups`: one
    /// code per row, for a step that reads them of new rows too.
    fn predict(&self, x_prefixed: &Mat, groups: Option<&[usize]>) -> Result<Mat> {
        let z = self.preprocessing.transform(x_prefixed, groups)?;
        match &self.model {
            LatentModel::Pls(pls) => pls.predict(&z).map(one_column),
            LatentModel::Several(pls) => pls.predict(&z),
            LatentModel::Pca => Err(Error::new(
                "patworks:modelSelection:QueryX",
                "PCA does not predict.",
            )),
        }
    }
}

/// Data shared by every fit: the spectra after the leading row-wise steps
/// (fitted once: they learn nothing from other rows; of a chain, `state` has
/// the columns there) and the rest of the chain, fitted on each replicate's
/// rows.
struct Context<'a> {
    template: &'a Template,
    x: Mat,
    /// Columns of the raw spectra (before any step): `max(size(X))` of
    /// fitBootstrapModel's rank cut is taken on the raw replicate.
    raw_cols: usize,
    axis: Option<Vec<f64>>,
    state: State,
    rest: Rest,
}

/// One response as the matrix that several are.
fn one_column(y: Vec<f64>) -> Mat {
    Mat {
        rows: y.len(),
        cols: 1,
        data: y,
    }
}

/// The parts of a fitted PLS that the bootstrap reads.
struct PlsParts<'a> {
    x_loadings: &'a Mat,
    x_weights: &'a Mat,
    x_scores: &'a Mat,
    /// Responses by components.
    y_loadings: Mat,
    /// Variables by responses.
    coef: Mat,
    explained_x: &'a [f64],
    stable: usize,
}

impl LatentModel {
    /// The PLS of the template on the prepared rows `z`: of one response
    /// what `pls()` fits, of several one set of components for all.
    fn fit_pls(z: &Mat, y: &Mat, count: usize, template: &Template) -> Result<LatentModel> {
        let Template {
            scale, algorithm, ..
        } = *template;
        if y.cols == 1 {
            return fit_pls(z, &y.data, count, scale, algorithm).map(LatentModel::Pls);
        }
        let algorithm = match algorithm {
            PlsAlgorithm::Ikpls1 => Algorithm::Ikpls1,
            PlsAlgorithm::Ikpls2 => Algorithm::Ikpls2,
            other => Algorithm::parse(other.name())?, // (refused, by its name)
        };
        let options = Pls2Options {
            num_components: count,
            scale,
            algorithm,
        };
        Pls2::fit(z, y, &options).map(LatentModel::Several)
    }

    fn parts(&self) -> PlsParts<'_> {
        match self {
            LatentModel::Pls(m) => PlsParts {
                x_loadings: &m.x_loadings,
                x_weights: &m.x_weights,
                x_scores: &m.x_scores,
                y_loadings: Mat {
                    rows: 1,
                    cols: m.y_loadings.len(),
                    data: m.y_loadings.clone(),
                },
                coef: one_column(m.coef.clone()),
                explained_x: &m.explained_x_variance_ratio,
                stable: m.max_stable_components,
            },
            LatentModel::Several(m) => PlsParts {
                x_loadings: &m.x_loadings,
                x_weights: &m.x_weights,
                x_scores: &m.x_scores,
                y_loadings: m.y_loadings.clone(),
                coef: transpose(&m.coef),
                explained_x: &m.explained_x_variance_ratio,
                stable: m.max_stable_components,
            },
            LatentModel::Pca => unreachable!("a PCA has no PLS parts"),
        }
    }
}

fn rank_deficient(message: &str) -> Error {
    Error::new("patworks:modelSelection:RankDeficient", message)
}

impl Context<'_> {
    /// The group codes of `rows` (with repeats), when the chain has groups.
    fn groups_of(&self, rows: &[usize]) -> Option<Vec<usize>> {
        match &self.rest {
            Rest::Plain(_) => None,
            Rest::Chain { groups, .. } => pick_groups(groups.as_deref(), rows),
        }
    }

    /// Fit on `rows` of the data (with repeats), responses `y_rows` for PLS;
    /// `count` components (PCA: k plus extra components).
    fn fit(
        &self,
        rows: &[usize],
        y_rows: Option<&Mat>,
        count: usize,
        required: usize,
    ) -> Result<(FittedModel, Values)> {
        let x = self.x.select_rows(rows);
        let (fitted, z) = match &self.rest {
            Rest::Plain(p) => {
                let (f, z) = p.fit_transform(&x, self.axis.as_deref())?;
                (FittedRest::Plain(f), z)
            }
            Rest::Chain { chain, .. } => {
                // PCA has no responses, and several are more than a step here learns
                // from: the chain's steps then learn none (checked up front).
                let y: Vec<f64> = match y_rows {
                    Some(y) if y.cols == 1 => y.data.clone(),
                    _ => vec![f64::NAN; rows.len()],
                };
                let g = self.groups_of(rows);
                let (f, z) = chain.fit_from(&x, Some(&y), g.as_deref(), self.state.clone())?;
                (FittedRest::Chain(f), z)
            }
        };
        match self.template.kind {
            Kind::Pls => {
                let y = y_rows.expect("PLS responses");
                let model = LatentModel::fit_pls(&z, y, count, self.template)?;
                let pls = model.parts();
                if pls.stable < required {
                    return Err(rank_deficient(
                        "A PLS replicate has insufficient stable components.",
                    ));
                }
                let (p, q) = (z.cols, y.cols);
                let k = required;
                let take = |m: &Mat| m.select_columns(0, k);
                let loadings = take(pls.x_loadings);
                let weights = take(pls.x_weights);
                let scores = take(pls.x_scores);
                let norms: Vec<f64> = (0..k)
                    .map(|a| {
                        (0..p)
                            .map(|j| weights.get(j, a).powi(2))
                            .sum::<f64>()
                            .sqrt()
                    })
                    .collect();
                // Of each response c by itself: VIP_jc = sqrt(p sum_a SSY_ac w_ja^2
                // / sum_a SSY_ac), SSY_ac = q_ac^2 t_a't_a, w_a normalised.
                let mut vip = Mat::zeros(p, q);
                for c in 0..q {
                    let explained: Vec<f64> = (0..k)
                        .map(|a| {
                            let tt: f64 = (0..scores.rows).map(|i| scores.get(i, a).powi(2)).sum();
                            tt * pls.y_loadings.get(c, a).powi(2)
                        })
                        .collect();
                    let total: f64 = explained.iter().sum();
                    for j in 0..p {
                        let s: f64 = (0..k)
                            .map(|a| (weights.get(j, a) / norms[a]).powi(2) * explained[a])
                            .sum();
                        vip.data[j * q + c] = (p as f64 * s / total).sqrt();
                    }
                }
                let values = Values {
                    loadings,
                    weights: Some(weights),
                    scores,
                    coef: pls.coef,
                    vip,
                    variance_explained: pls.explained_x[..k.min(pls.explained_x.len())].to_vec(),
                };
                Ok((
                    FittedModel {
                        preprocessing: fitted,
                        model,
                    },
                    values,
                ))
            }
            Kind::Pca => {
                let pca = Pca::fit_with(&z, Some(count), Solver::Full)?;
                let ev = &pca.explained_variance;
                let top = ev.iter().copied().fold(f64::NAN, f64::max);
                // fitBootstrapModel.m: max(size(X)) of the raw replicate rows
                // (before the pipeline's steps), not of the preprocessed ones.
                let cut = rows.len().max(self.raw_cols) as f64 * crate::linear::spacing(top);
                let rank = ev.iter().filter(|&&v| v > cut).count();
                if rank < required {
                    return Err(rank_deficient(
                        "A PCA replicate has insufficient numerical rank.",
                    ));
                }
                let keep = rank.min(pca.components.rows);
                let p = z.cols;
                let mut loadings = Mat::zeros(p, keep);
                for a in 0..keep {
                    for j in 0..p {
                        loadings.data[j * keep + a] = pca.components.get(a, j);
                    }
                }
                let scores = pca.x_scores.select_columns(0, keep);
                let values = Values {
                    loadings,
                    weights: None,
                    scores,
                    coef: Mat::zeros(0, 0),
                    vip: Mat::zeros(0, 0),
                    variance_explained: pca.explained_variance_ratio
                        [..required.min(pca.explained_variance_ratio.len())]
                        .to_vec(),
                };
                Ok((
                    FittedModel {
                        preprocessing: fitted,
                        model: LatentModel::Pca,
                    },
                    values,
                ))
            }
        }
    }
}

// ------------------------------------------------------------------ alignment

#[derive(Clone, Debug, PartialEq)]
pub struct AlignmentInfo {
    pub correlations_before: Vec<f64>,
    pub correlations_after: Vec<f64>,
    pub components_available: usize,
    pub rotation_magnitude: f64,
    pub reflection: bool,
    pub rotation_determinant: f64,
    pub objective_before: f64,
    pub objective_after: f64,
}

fn matmul(a: &Mat, b: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        for k in 0..a.cols {
            let v = a.get(i, k);
            if v == 0.0 {
                continue;
            }
            for j in 0..b.cols {
                out.data[i * b.cols + j] += v * b.get(k, j);
            }
        }
    }
    out
}

fn transpose(a: &Mat) -> Mat {
    let mut out = Mat::zeros(a.cols, a.rows);
    for i in 0..a.rows {
        for j in 0..a.cols {
            out.data[j * a.rows + i] = a.get(i, j);
        }
    }
    out
}

fn identity(k: usize) -> Mat {
    let mut m = Mat::zeros(k, k);
    for i in 0..k {
        m.data[i * k + i] = 1.0;
    }
    m
}

fn frobenius_sq(a: &Mat) -> f64 {
    a.data.iter().map(|v| v * v).sum()
}

/// Determinant by Gaussian elimination with partial pivoting.
fn determinant(a: &Mat) -> f64 {
    let n = a.rows;
    let mut m = a.data.clone();
    let mut det = 1.0;
    for c in 0..n {
        let mut pivot = c;
        for r in c + 1..n {
            if m[r * n + c].abs() > m[pivot * n + c].abs() {
                pivot = r;
            }
        }
        if m[pivot * n + c] == 0.0 {
            return 0.0;
        }
        if pivot != c {
            for j in 0..n {
                m.swap(c * n + j, pivot * n + j);
            }
            det = -det;
        }
        let d = m[c * n + c];
        det *= d;
        for r in c + 1..n {
            let f = m[r * n + c] / d;
            for j in c..n {
                m[r * n + j] -= f * m[c * n + j];
            }
        }
    }
    det
}

/// Pearson correlations between the columns of `a` and `b` (k x m); a zero
/// column correlates 0.
fn column_correlations(a: &Mat, b: &Mat) -> Mat {
    let centre = |m: &Mat| {
        let means = m.column_means();
        let mut c = m.clone();
        for i in 0..m.rows {
            for j in 0..m.cols {
                c.data[i * m.cols + j] -= means[j];
            }
        }
        let norms: Vec<f64> = (0..m.cols)
            .map(|j| {
                let n = (0..m.rows).map(|i| c.get(i, j).powi(2)).sum::<f64>().sqrt();
                if n == 0.0 {
                    1.0
                } else {
                    n
                }
            })
            .collect();
        for i in 0..m.rows {
            for j in 0..m.cols {
                c.data[i * m.cols + j] /= norms[j];
            }
        }
        c
    };
    matmul(&transpose(&centre(a)), &centre(b))
}

fn normalize_block(x: &Mat) -> Result<Mat> {
    let scale = frobenius_sq(x).sqrt();
    if !(scale.is_finite() && scale > 0.0) {
        return Err(Error::new(
            "patworks:modelSelection:DegenerateAlignment",
            "A requested Procrustes block has zero or nonfinite norm.",
        ));
    }
    let mut out = x.clone();
    for v in out.data.iter_mut() {
        *v /= scale;
    }
    Ok(out)
}

fn stack(a: &Mat, b: &Mat) -> Mat {
    let mut data = a.data.clone();
    data.extend_from_slice(&b.data);
    Mat {
        rows: a.rows + b.rows,
        cols: a.cols,
        data,
    }
}

/// `alignLatentFactors`: Q (m x k) such that `replicate * Q` matches
/// `reference` (p x k).
pub fn align_latent_factors(
    reference: &Mat,
    replicate: &Mat,
    method: Alignment,
    t_reference: Option<&Mat>,
    t_replicate: Option<&Mat>,
    mode: ProcrustesMode,
    allow_reflection: bool,
) -> Result<(Mat, AlignmentInfo)> {
    let k = reference.cols;
    let m = replicate.cols;
    let c = column_correlations(reference, replicate);
    let mut selection = Mat::zeros(m, k);
    let mut info = AlignmentInfo {
        correlations_before: (0..k)
            .map(|a| if a < m { c.get(a, a) } else { f64::NAN })
            .collect(),
        correlations_after: vec![f64::NAN; k],
        components_available: m,
        rotation_magnitude: 0.0,
        reflection: false,
        rotation_determinant: 1.0,
        objective_before: f64::NAN,
        objective_after: f64::NAN,
    };
    let match_first = method == Alignment::Correlation
        || (method == Alignment::Procrustes && (m > k || !allow_reflection));
    if match_first {
        let mut available = vec![true; m];
        for component in 0..k {
            let mut chosen = None;
            let mut best = f64::NEG_INFINITY;
            for j in 0..m {
                let v = if available[j] {
                    c.get(component, j).abs()
                } else {
                    f64::NEG_INFINITY
                };
                // MATLAB max: the first of equal maxima, NaN ignored
                // (index 1 when every value is NaN).
                if !v.is_nan() && (chosen.is_none() || v > best) {
                    chosen = Some(j);
                    best = v;
                }
            }
            let chosen = chosen.unwrap_or(0);
            available[chosen] = false;
            let corr = c.get(component, chosen);
            let orientation = if corr < 0.0 { -1.0 } else { 1.0 };
            selection.data[chosen * k + component] = orientation;
        }
    } else {
        for a in 0..k.min(m) {
            selection.data[a * k + a] = 1.0;
        }
    }
    let matched = matmul(replicate, &selection);
    let matched_scores = t_replicate.map(|t| matmul(t, &selection));
    let mut rotation = identity(k);
    if method == Alignment::Procrustes {
        let need = || {
            Error::new(
                "patworks:modelSelection:DegenerateAlignment",
                "A requested Procrustes block has zero or nonfinite norm.",
            )
        };
        let (a, b) = match mode {
            ProcrustesMode::Scores => (
                normalize_block(t_reference.ok_or_else(need)?)?,
                normalize_block(matched_scores.as_ref().ok_or_else(need)?)?,
            ),
            ProcrustesMode::Loadings => (normalize_block(reference)?, normalize_block(&matched)?),
            ProcrustesMode::Both => (
                stack(
                    &normalize_block(t_reference.ok_or_else(need)?)?,
                    &normalize_block(reference)?,
                ),
                stack(
                    &normalize_block(matched_scores.as_ref().ok_or_else(need)?)?,
                    &normalize_block(&matched)?,
                ),
            ),
        };
        let cross = matmul(&transpose(&b), &a);
        let svd = svd_econ(&cross);
        rotation = matmul(&svd.u, &transpose(&svd.v));
        if !allow_reflection && determinant(&rotation) < 0.0 {
            let mut d = identity(k);
            d.data[k * k - 1] = -1.0;
            rotation = matmul(&matmul(&svd.u, &d), &transpose(&svd.v));
        }
        let diff = |x: &Mat| {
            let mut out = x.clone();
            for (o, v) in out.data.iter_mut().zip(&a.data) {
                *o -= v;
            }
            frobenius_sq(&out)
        };
        info.objective_before = diff(&b);
        info.objective_after = diff(&matmul(&b, &rotation));
        let mut delta = rotation.clone();
        for i in 0..k {
            delta.data[i * k + i] -= 1.0;
        }
        info.rotation_magnitude = frobenius_sq(&delta).sqrt();
        info.rotation_determinant = determinant(&rotation);
    }
    let q = matmul(&selection, &rotation);
    info.reflection = if m == k {
        determinant(&q) < 0.0
    } else {
        selection.data.iter().any(|&v| v < 0.0)
    };
    let after = column_correlations(reference, &matmul(replicate, &q));
    info.correlations_after = (0..k).map(|a| after.get(a, a)).collect();
    Ok((q, info))
}

// ------------------------------------------------------------------ draws

struct Draws {
    indices: Vec<Vec<usize>>,
    jackknife: Vec<Vec<usize>>,
    num_groups: usize,
    wild: Vec<Vec<f64>>,
}

fn leave_one_out(n: usize) -> Vec<Vec<usize>> {
    (0..n)
        .map(|i| (0..n).filter(|&r| r != i).collect())
        .collect()
}

/// `drawBootstrapIndices` on one mt19937ar stream (see the module notes).
fn draw_indices(
    n: usize,
    b: usize,
    groups: Option<&[usize]>,
    seed: u32,
    make_jackknife: bool,
    resample: Resample,
    block_length: usize,
) -> Draws {
    let mut stream = Mt19937::matlab(seed);
    let mut indices = Vec::with_capacity(b);
    let mut jackknife = Vec::new();
    let mut wild = Vec::new();
    let mut num_groups = 0;
    match resample {
        Resample::MovingBlock => {
            let l = block_length;
            let blocks = n.div_ceil(l);
            for _ in 0..b {
                let starts: Vec<usize> = (0..blocks).map(|_| stream.randi(n) - 1).collect();
                let mut seq = Vec::with_capacity(blocks * l);
                for s in starts {
                    for o in 0..l {
                        seq.push((s + o) % n);
                    }
                }
                seq.truncate(n);
                indices.push(seq);
            }
            if make_jackknife {
                let count = n / l;
                jackknife = if count >= 2 {
                    (0..count)
                        .map(|block| {
                            (0..n)
                                .filter(|&r| r < block * l || r >= (block + 1) * l)
                                .collect()
                        })
                        .collect()
                } else {
                    leave_one_out(n)
                };
            }
        }
        Resample::WildRademacher | Resample::WildMammen => {
            let (codes, units): (Vec<usize>, usize) = match groups {
                Some(g) => {
                    num_groups = g.iter().map(|c| c + 1).max().unwrap_or(0);
                    (g.to_vec(), num_groups)
                }
                None => ((0..n).collect(), n),
            };
            let s5 = 5f64.sqrt();
            let p_mammen = (s5 + 1.0) / (2.0 * s5);
            let lo = -(s5 - 1.0) / 2.0;
            let hi = (s5 + 1.0) / 2.0;
            for _ in 0..b {
                indices.push((0..n).collect());
                let unit: Vec<f64> = (0..units)
                    .map(|_| {
                        let u = stream.rand();
                        if resample == Resample::WildRademacher {
                            if u < 0.5 {
                                -1.0
                            } else {
                                1.0
                            }
                        } else if u < p_mammen {
                            lo
                        } else {
                            hi
                        }
                    })
                    .collect();
                wild.push(codes.iter().map(|&c| unit[c]).collect());
            }
            if make_jackknife {
                jackknife = match groups {
                    None => leave_one_out(n),
                    Some(g) => (0..num_groups)
                        .map(|i| (0..n).filter(|&r| g[r] != i).collect())
                        .collect(),
                };
            }
        }
        _ => match groups {
            None => {
                for _ in 0..b {
                    indices.push((0..n).map(|_| stream.randi(n) - 1).collect());
                }
                if make_jackknife {
                    jackknife = leave_one_out(n);
                }
            }
            Some(g) => {
                num_groups = g.iter().map(|c| c + 1).max().unwrap_or(0);
                let members: Vec<Vec<usize>> = (0..num_groups)
                    .map(|i| (0..n).filter(|&r| g[r] == i).collect())
                    .collect();
                for _ in 0..b {
                    let mut rows = Vec::new();
                    for _ in 0..num_groups {
                        rows.extend_from_slice(&members[stream.randi(num_groups) - 1]);
                    }
                    indices.push(rows);
                }
                if make_jackknife {
                    jackknife = (0..num_groups)
                        .map(|i| (0..n).filter(|&r| g[r] != i).collect())
                        .collect();
                }
            }
        },
    }
    Draws {
        indices,
        jackknife,
        num_groups,
        wild,
    }
}

// ------------------------------------------------------------------ summaries

/// Hyndman and Fan type 7 quantile of finite `values` (not empty).
pub fn quantile7(values: &[f64], probability: f64) -> f64 {
    let mut sorted = values.to_vec();
    crate::sort::sort_f64(&mut sorted);
    let n = sorted.len();
    let h = 1.0 + (n as f64 - 1.0) * probability.clamp(0.0, 1.0);
    let lo = h.floor();
    let hi = h.ceil();
    let fraction = h - lo;
    let (a, b) = (sorted[lo as usize - 1], sorted[hi as usize - 1]);
    a + fraction * (b - a)
}

/// Standard normal CDF, `0.5 erfc(-x/sqrt(2))`.
fn norm_cdf(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    let p = gamma_inc(x * x / 2.0, 0.5);
    if x >= 0.0 {
        0.5 + 0.5 * p
    } else {
        0.5 - 0.5 * p
    }
}

fn mean_std(values: &[f64]) -> (f64, f64) {
    let n = values.len();
    if n == 0 {
        return (f64::NAN, f64::NAN);
    }
    let mean = values.iter().sum::<f64>() / n as f64;
    if n == 1 {
        return (mean, 0.0);
    }
    let var = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / (n - 1) as f64;
    (mean, var.sqrt())
}

fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let mut s = values.to_vec();
    crate::sort::sort_f64(&mut s);
    let n = s.len();
    if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.0
    }
}

/// `summarizeInterval`: `boot` holds `count` replicates of the `d` elements
/// (replicate-major), `jack` holds `jcount` jackknife estimates.
#[allow(clippy::too_many_arguments)]
fn summarize_interval(
    original: &[f64],
    rows: usize,
    cols: usize,
    boot: &[f64],
    count: usize,
    jack: &[f64],
    jcount: usize,
    confidence: f64,
    method: IntervalMethod,
    keep: bool,
) -> Block {
    let d = rows * cols;
    let nan = || vec![f64::NAN; d];
    let mut block = Block {
        rows,
        cols,
        original: original.to_vec(),
        mean: nan(),
        standard_deviation: nan(),
        bias: nan(),
        lower: nan(),
        upper: nan(),
        simultaneous_lower: nan(),
        simultaneous_upper: nan(),
        simultaneous_critical_value: vec![f64::NAN; cols],
        bias_correction: vec![0.0; d],
        acceleration: vec![0.0; d],
        valid_counts: vec![0.0; d],
        jackknife_counts: vec![0.0; d],
        lower_probability: vec![(1.0 - confidence) / 2.0; d],
        upper_probability: vec![1.0 - (1.0 - confidence) / 2.0; d],
        bias_correction_clipped: vec![false; d],
        degenerate_jackknife: vec![false; d],
        insufficient_jackknife: vec![false; d],
        singular_bca_correction: vec![false; d],
        bootstraps: None,
        jackknife_estimates: None,
    };
    let use_bc = matches!(method, IntervalMethod::Bc | IntervalMethod::Bca);
    // [-sqrt2 erfcinv(1 - c), -sqrt2 erfcinv(1 + c)] = Phi^-1((1 -+ c)/2).
    let normal = [
        norm_ppf((1.0 - confidence) / 2.0),
        norm_ppf((1.0 + confidence) / 2.0),
    ];
    for e in 0..d {
        let values: Vec<f64> = (0..count)
            .map(|b| boot[b * d + e])
            .filter(|v| v.is_finite())
            .collect();
        let jvalues: Vec<f64> = (0..jcount)
            .map(|j| jack[j * d + e])
            .filter(|v| v.is_finite())
            .collect();
        block.valid_counts[e] = values.len() as f64;
        block.jackknife_counts[e] = jvalues.len() as f64;
        let (avg, sd) = mean_std(&values);
        block.mean[e] = avg;
        block.standard_deviation[e] = sd;
        let t = original[e];
        block.bias[e] = avg - t;
        let n = values.len();
        if n < 2 || !t.is_finite() {
            continue;
        }
        let mut z0 = 0.0;
        let mut a = 0.0;
        if use_bc {
            let below = values.iter().filter(|&&v| v < t).count() as f64;
            let ties = values.iter().filter(|&&v| v == t).count() as f64;
            let probability = (below + 0.5 * ties) / n as f64;
            let bounded = probability.clamp(0.5 / n as f64, 1.0 - 0.5 / n as f64);
            block.bias_correction_clipped[e] = bounded != probability;
            z0 = norm_ppf(bounded);
            block.bias_correction[e] = z0;
        }
        if method == IntervalMethod::Bca {
            if jvalues.len() < 2 {
                block.insufficient_jackknife[e] = true;
                continue;
            }
            let jm = jvalues.iter().sum::<f64>() / jvalues.len() as f64;
            let delta: Vec<f64> = jvalues.iter().map(|v| jm - v).collect();
            let scale = delta.iter().fold(0.0f64, |m, v| m.max(v.abs()));
            if scale == 0.0 {
                block.degenerate_jackknife[e] = true;
            } else {
                let num: f64 = delta.iter().map(|v| (v / scale).powi(3)).sum();
                let den: f64 = delta.iter().map(|v| (v / scale).powi(2)).sum();
                a = num / (6.0 * den.powf(1.5));
            }
            block.acceleration[e] = a;
        }
        if use_bc {
            let den = [1.0 - a * (z0 + normal[0]), 1.0 - a * (z0 + normal[1])];
            if den.iter().any(|&v| v <= 0.0) {
                block.singular_bca_correction[e] = true;
                continue;
            }
            block.lower_probability[e] = norm_cdf(z0 + (z0 + normal[0]) / den[0]);
            block.upper_probability[e] = norm_cdf(z0 + (z0 + normal[1]) / den[1]);
        }
        let mut q = [
            quantile7(&values, block.lower_probability[e]),
            quantile7(&values, block.upper_probability[e]),
        ];
        if method == IntervalMethod::Basic {
            q = [2.0 * t - q[1], 2.0 * t - q[0]];
        }
        block.lower[e] = q[0];
        block.upper[e] = q[1];
    }
    simultaneous_bands(&mut block, boot, count, confidence);
    if keep {
        block.bootstraps = Some((count, boot.to_vec()));
        block.jackknife_estimates = Some((jcount, jack.to_vec()));
    }
    block
}

/// `computeSimultaneousBands`: sup-t bands per column.
fn simultaneous_bands(block: &mut Block, boot: &[f64], count: usize, confidence: f64) {
    if count < 2 {
        return;
    }
    let (rows, cols) = (block.rows, block.cols);
    let d = rows * cols;
    for col in 0..cols {
        let element = |r: usize| r * cols + col;
        let top = (0..rows)
            .map(|r| block.original[element(r)].abs())
            .filter(|v| !v.is_nan())
            .fold(f64::NAN, f64::max);
        let floor =
            crate::linear::spacing(if top.is_nan() { 0.0 } else { top }).max(f64::MIN_POSITIVE);
        let active: Vec<usize> = (0..rows)
            .filter(|&r| {
                let (o, s) = (
                    block.original[element(r)],
                    block.standard_deviation[element(r)],
                );
                o.is_finite() && s.is_finite() && s > floor
            })
            .collect();
        if active.is_empty() {
            continue;
        }
        let sup: Vec<f64> = (0..count)
            .map(|b| {
                // MATLAB max ignores NaN; all NaN gives NaN.
                active
                    .iter()
                    .map(|&r| {
                        let e = element(r);
                        (boot[b * d + e] - block.original[e]).abs() / block.standard_deviation[e]
                    })
                    .filter(|v| !v.is_nan())
                    .fold(f64::NAN, f64::max)
            })
            .filter(|v| v.is_finite())
            .collect();
        if sup.len() >= 2 {
            let crit = quantile7(&sup, confidence);
            block.simultaneous_critical_value[col] = crit;
            for r in 0..rows {
                let e = element(r);
                let (o, s) = (block.original[e], block.standard_deviation[e]);
                if o.is_finite() && s.is_finite() {
                    block.simultaneous_lower[e] = o - crit * s;
                    block.simultaneous_upper[e] = o + crit * s;
                }
            }
        }
    }
}

/// What a run allocates, in bytes, for the address bound: every term that
/// grows with the draws (wasm32: `usize` is 4 bytes; vectors carry 12-byte
/// headers; the result is packed into one f64 buffer that the binding copies
/// once more when JavaScript reads it).
struct Footprint {
    draws: f64,
    jackknife: f64,
    n: f64,
    responses: f64,
    /// Rows per draw (an upper bound before the draws are made).
    rows_per_draw: f64,
    k: f64,
    /// Elements of the requested quantities other than scores.
    nonscore: f64,
    scores: bool,
    /// The scores' largest in-bag multiplicity (an estimate before the draws).
    width: f64,
    keep: bool,
    oob: bool,
    query_rows: f64,
}

impl Footprint {
    fn bytes(&self) -> f64 {
        let (b, j, n, k) = (self.draws, self.jackknife, self.n, self.k);
        let appearances = b * self.rows_per_draw;
        let fits = b + j;
        let keep = if self.keep { 1.0 } else { 0.0 };
        // Row indices: the draws (4 + header), the f64 copy made for the
        // result, the packed buffer and its copy.
        let mut bytes = 28.0 * appearances + 16.0 * b + 28.0 * n * j;
        // Per fit: diagnostics, alignment, the replicate record and the
        // diagnostics' packed copies.
        bytes += fits * (80.0 * k + 700.0);
        // Quantities: each fit's values and their collection into one array;
        // KeepBootstraps copies that array into the block, the packed buffer
        // and its copy.
        bytes += self.nonscore * fits * (16.0 + 24.0 * keep);
        if self.scores {
            // Every in-bag appearance: the replicate's scores, per row and
            // pooled (with headers), the pooled array and summaries.
            bytes += appearances * (32.0 * k + 80.0);
            bytes += n * k * 8.0 * (self.width + j) * (1.0 + 3.0 * keep);
        }
        if self.oob {
            // The n x B matrix (of one response at a time) and each replicate's
            // out-of-bag rows and predictions.
            bytes += (4.0 + 16.0 * self.responses) * n * b;
        }
        // Query predictions: each replicate's, the nq x B matrix, mu (nq x n).
        bytes += self.query_rows * (self.responses * (16.0 * b + 64.0) + 8.0 * n);
        bytes
    }
}

/// The engine's address-space bound (`BootstrapOptions::address_limit_mb`).
fn check_address(bytes: f64, limit_mb: f64) -> Result<()> {
    if bytes > limit_mb * 1048576.0 {
        return Err(Error::new(
            "patworks:modelSelection:MemoryLimit",
            format!(
                "The bootstrap needs about {} MB, more than this engine can address ({limit_mb} MB at most).",
                megabytes(bytes)
            ),
        ));
    }
    Ok(())
}

/// Bytes as MB for a message: whole MB, or three significant digits below 10 MB.
fn megabytes(bytes: f64) -> String {
    let mb = bytes / 1048576.0;
    if mb >= 10.0 {
        format!("{mb:.0}")
    } else {
        format!("{}", format!("{mb:.3e}").parse::<f64>().unwrap_or(mb))
    }
}

/// `jackknifePlusRanks`: 1-based ranks, (0, 0) when they do not exist. The
/// upper one comes from the confidence itself, since 1 - 0.9975 is not 0.0025.
pub fn jackknife_plus_ranks(n: usize, confidence: f64) -> (usize, usize) {
    let upper = crate::columns::coverage_rank(n, confidence);
    match n + 1 - upper {
        0 => (0, 0),
        lower => (lower, upper),
    }
}

// ------------------------------------------------------------------ run

/// One replicate's output (`bootstrapReplicateTask`).
struct Replicate {
    values: Option<Values>,
    diagnostics: ReplicateDiagnostics,
    oob_rows: Vec<usize>,
    oob_pred: Vec<f64>,
    query_pred: Vec<f64>,
}

fn failed(k: usize, error: &Error) -> Replicate {
    Replicate {
        values: None,
        diagnostics: ReplicateDiagnostics {
            success: false,
            error_identifier: error.id.to_string(),
            message: error.message.clone(),
            correlations_before: vec![f64::NAN; k],
            correlations_after: vec![f64::NAN; k],
            rotation_magnitude: f64::NAN,
            components_available: f64::NAN,
            reflection: false,
            rotation_determinant: f64::NAN,
            alignment_objective_before: f64::NAN,
            alignment_objective_after: f64::NAN,
        },
        oob_rows: Vec::new(),
        oob_pred: Vec::new(),
        query_pred: Vec::new(),
    }
}

fn validate(
    template: &Template,
    n: usize,
    y: Option<&Mat>,
    options: &BootstrapOptions,
) -> Result<()> {
    let k = template.components;
    if k < 1 {
        return Err(Error::new(
            "patworks:modelSelection:Components",
            "Bootstrap requires a fixed positive integer component count.",
        ));
    }
    if options.num_bootstraps < 50 {
        return Err(Error::new(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "NumBootstraps must be at least 50.",
        ));
    }
    if !(options.confidence > 0.0 && options.confidence < 1.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThan",
            "Confidence must lie between 0 and 1 (exclusive).",
        ));
    }
    if !(options.max_memory_mb.is_finite() && options.max_memory_mb > 0.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBePositive",
            "MaxMemoryMB must be positive and finite.",
        ));
    }
    if n < k + 3 || (template.kind == Kind::Pls && n < 2 * k + 2) {
        return Err(Error::new(
            "patworks:modelSelection:TooFewSamples",
            "Too few rows support the requested bootstrap components and deletion fits.",
        ));
    }
    if template.kind == Kind::Pls && y.is_none_or(|y| y.rows != n || y.cols == 0) {
        return Err(Error::new(
            "patworks:modelSelection:Responses",
            "PLS requires a numeric response row per sample.",
        ));
    }
    let wild = options.resample.is_wild();
    if wild && template.kind != Kind::Pls {
        return Err(Error::new(
            "patworks:modelSelection:Resample",
            "Wild residual bootstrap applies to PLS regression models only.",
        ));
    }
    let needs_groups = options.resample == Resample::Groups;
    match &options.groups {
        Some(g) => {
            if !(needs_groups || wild) {
                return Err(Error::new(
                    "patworks:modelSelection:Groups",
                    "Supply Groups only with Resample=groups or wild bootstrap.",
                ));
            }
            if g.len() != n {
                return Err(Error::new(
                    "patworks:modelSelection:Groups",
                    "Group resampling needs one explicit finite, nonmissing group label per row.",
                ));
            }
        }
        None if needs_groups => {
            return Err(Error::new(
                "patworks:modelSelection:Groups",
                "Group resampling needs one explicit finite, nonmissing group label per row.",
            ))
        }
        None => {}
    }
    if let Some(l) = options.block_length {
        if options.resample != Resample::MovingBlock {
            return Err(Error::new(
                "patworks:modelSelection:BlockLength",
                "Supply BlockLength only when Resample=\"moving-block\".",
            ));
        }
        if l < 2 || l >= n {
            return Err(Error::new(
                "patworks:modelSelection:BlockLength",
                "BlockLength must be an integer >= 2 and < size(X,1).",
            ));
        }
    }
    if options.query_x.is_some() && template.kind != Kind::Pls {
        return Err(Error::new(
            "patworks:modelSelection:QueryX",
            "QueryX prediction intervals are supported for bootstrapPLS only.",
        ));
    }
    Ok(())
}

fn resolve_quantities(kind: Kind, given: &Option<Vec<Quantity>>) -> Result<Vec<Quantity>> {
    let list = match given {
        Some(list) => list.clone(),
        None => match kind {
            Kind::Pls => vec![
                Quantity::Loadings,
                Quantity::Weights,
                Quantity::Reg,
                Quantity::Vip,
            ],
            Kind::Pca => vec![Quantity::Loadings, Quantity::Scores],
        },
    };
    if list.is_empty() {
        return Err(Error::new(
            "patworks:modelSelection:Quantities",
            "Select at least one supported bootstrap quantity.",
        ));
    }
    let mut out: Vec<Quantity> = Vec::new();
    for q in list {
        let allowed = match kind {
            Kind::Pls => true,
            Kind::Pca => matches!(q, Quantity::Loadings | Quantity::Scores),
        };
        if !allowed {
            return Err(quantities());
        }
        if !out.contains(&q) {
            out.push(q);
        }
    }
    Ok(out)
}

/// The values of quantity `q` as (rows, cols, data row-major).
fn quantity_values(values: &Values, q: Quantity) -> (usize, usize, Vec<f64>) {
    match q {
        Quantity::Loadings => (
            values.loadings.rows,
            values.loadings.cols,
            values.loadings.data.clone(),
        ),
        Quantity::Weights => {
            let w = values.weights.as_ref().expect("PLS weights");
            (w.rows, w.cols, w.data.clone())
        }
        Quantity::Reg => (
            values.coef.rows,
            values.coef.cols,
            values.coef.data.clone(),
        ),
        Quantity::Vip => (values.vip.rows, values.vip.cols, values.vip.data.clone()),
        Quantity::Scores => (
            values.scores.rows,
            values.scores.cols,
            values.scores.data.clone(),
        ),
    }
}

/// `bootstrapPLS` / `bootstrapPCA` of `x` (raw spectra, n x p) with
/// `y` (PLS) and the template's preprocessing on axis `axis`.
pub fn run_latent_bootstrap(
    template: &Template,
    x: &Mat,
    y: Option<&[f64]>,
    axis: Option<&[f64]>,
    options: &BootstrapOptions,
) -> Result<BootstrapResult> {
    let y = y.map(|y| one_column(y.to_vec()));
    run_bootstrap(template, None, x, y.as_ref(), axis, options)
}

/// `bootstrapPLS` of the responses `y`, a column for each: the template's
/// steps or, as in [`run_latent_bootstrap_chain`], a `chain` with the groups
/// of the rows. With one column it is either of those functions. Of a chain
/// no step may learn from several responses.
pub fn run_latent_bootstrap_several(
    template: &Template,
    chain: Option<(&Chain, Option<&[usize]>)>,
    x: &Mat,
    y: &Mat,
    axis: Option<&[f64]>,
    options: &BootstrapOptions,
) -> Result<BootstrapResult> {
    let Some((chain, groups)) = chain else {
        return run_bootstrap(template, None, x, Some(y), axis, options);
    };
    if let Some(step) = chain.uses_responses().filter(|_| y.cols > 1) {
        return Err(Error::new(
            "patworks:regression:ResponseSize",
            format!("{step} learns from one response; got {}.", y.cols),
        ));
    }
    run_chain(template, chain, groups, x, Some(y), axis, options)
}

/// [`run_latent_bootstrap`] with the template's preprocessing given as a
/// [`Chain`] (orthogonal filters, smoothers, band features, composites and
/// plain steps; no selectors and no PCA),
/// refitted in every replicate as PATworks refits the whole pipeline (leading
/// steps that treat every row by itself are applied once: the same numbers)
/// (`fitBootstrapModel`): each filter with the replicate's responses (PLS)
/// and `groups`, one code per row of `x`, drawn with the rows (GLSW
/// `Mode="grouped"` without `XExternal`; GroupCenter, which reads those of
/// the rows left out and of `query_groups` too). `template.preprocessing` must be
/// empty. A template without chain items gives the numbers of
/// [`run_latent_bootstrap`] with the same steps (the plain route is taken).
pub fn run_latent_bootstrap_chain(
    template: &Template,
    chain: &Chain,
    groups: Option<&[usize]>,
    x: &Mat,
    y: Option<&[f64]>,
    axis: Option<&[f64]>,
    options: &BootstrapOptions,
) -> Result<BootstrapResult> {
    let y = y.map(|y| one_column(y.to_vec()));
    run_chain(template, chain, groups, x, y.as_ref(), axis, options)
}

fn run_chain(
    template: &Template,
    chain: &Chain,
    groups: Option<&[usize]>,
    x: &Mat,
    y: Option<&Mat>,
    axis: Option<&[f64]>,
    options: &BootstrapOptions,
) -> Result<BootstrapResult> {
    if !template.preprocessing.steps.is_empty() {
        return Err(Error::new(
            "patworks:modelSelection:Template",
            "Give the preprocessing either as the template's steps or as a chain.",
        ));
    }
    let steps = plain_steps(chain, template.kind)?;
    if let Some(steps) = steps {
        let t = Template {
            preprocessing: Preprocessing::new(steps),
            ..template.clone()
        };
        return run_bootstrap(&t, None, x, y, axis, options);
    }
    if let Some(g) = groups {
        if g.len() != x.rows {
            return Err(Error::new(
                "patworks:preprocessing:SampleIDsSize",
                format!(
                    "Groups must have one value per sample: {} rows, {} groups.",
                    x.rows,
                    g.len()
                ),
            ));
        }
    }
    run_bootstrap(template, Some((chain, groups)), x, y, axis, options)
}

/// Refuse the steps a bootstrap cannot refit comparably, in branches too;
/// the steps of a chain that holds plain ones only, else `None`.
fn plain_steps(chain: &Chain, kind: Kind) -> Result<Option<Vec<crate::preprocess::Step>>> {
    let mut steps = Vec::new();
    let mut plain = true;
    for item in &chain.items {
        match item {
            ChainItem::Steps(p) => steps.extend(p.steps.iter().cloned()),
            ChainItem::Selector(_) => {
                return Err(Error::new(
                    "patworks:modelSelection:FeatureIdentity",
                    "Preprocessing must expose stable feature identities: a selector chooses other variables in each replicate.",
                ))
            }
            ChainItem::Filter(f) => {
                plain = false;
                if kind == Kind::Pca && f.uses_response() {
                    return Err(missing_response());
                }
            }
            ChainItem::Smoother(s) => {
                plain = false;
                if kind == Kind::Pca && s.needs_responses() {
                    return Err(missing_response());
                }
            }
            // Refitted on each draw, GroupCenter with the groups of its rows
            // (bootstrapReplicateTask's sliceMetadata).
            ChainItem::Prep(PrepStep::GroupCenter(_) | PrepStep::Imputer(_)) => plain = false,
            // VIPSelector and SRSelector select variables, from a model fitted
            // on all the rows.
            ChainItem::Prep(p) => {
                return Err(Error::new(
                    "patworks:modelSelection:FeatureIdentity",
                    format!("Preprocessing must expose stable feature identities: {} selects variables, from a model fitted on all the rows.", p.name()),
                ))
            }
            // runLatentBootstrap.m validateUnfitted: no decomposition before
            // the model, in branches neither; its axes turn and swap between
            // replicates, so coefficients on them cannot be compared.
            ChainItem::Pca(_) => {
                return Err(Error::new(
                    "patworks:modelSelection:Preprocessing",
                    "Bootstrap preprocessing must keep a comparable set of features: PCA scores before the model are other axes in each replicate.",
                ))
            }
            ChainItem::Composite(c) => {
                plain = false;
                for branch in c.chains() {
                    plain_steps(branch, kind)?;
                }
            }
        }
    }
    Ok(plain.then_some(steps))
}

fn missing_response() -> Error {
    Error::new(
        "patworks:preprocessing:MissingResponse",
        "This projection requires calibration responses Y.",
    )
}

fn run_bootstrap(
    template: &Template,
    chain: Option<(&Chain, Option<&[usize]>)>,
    x: &Mat,
    y: Option<&Mat>,
    axis: Option<&[f64]>,
    options: &BootstrapOptions,
) -> Result<BootstrapResult> {
    let n = x.rows;
    let k = template.components;
    validate(template, n, y, options)?;
    // Beyond PATworks, which takes complete spectra only (runLatentBootstrap.m):
    // gaps (NaN) that the first step fills, from the rows of each draw.
    let first = chain.and_then(|(chain, _)| chain.items.first());
    let fills = matches!(first, Some(ChainItem::Prep(p)) if p.accepts_missing());
    let usable = |v: &f64| v.is_finite() || (fills && v.is_nan());
    if !x.data.iter().all(usable) || y.is_some_and(|y| !y.is_finite()) {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "X and Y must be finite; a FittedImputer as the first step takes NaN in X.",
        ));
    }
    let quantities = resolve_quantities(template.kind, &options.quantities)?;
    let block_length = if options.resample == Resample::MovingBlock {
        Some(options.block_length.unwrap_or_else(|| {
            ((n as f64).cbrt().round() as usize).clamp(2, n.saturating_sub(1).max(2))
        }))
    } else {
        None
    };

    // Leading row-wise steps once, the rest per fit. Of a chain: only when
    // they fit the spectra and the queries, else all of it per fit, whose
    // error then says what failed.
    let split = if chain.is_some() {
        0
    } else {
        template.preprocessing.rowwise_prefix()
    };
    let hoisted = chain.and_then(|(chain, _)| {
        let mut leading = Leading::for_one();
        let (x, state, rest) = leading.apply(chain, x, axis).ok()?;
        let query = match &options.query_x {
            Some(q) => Some(leading.apply_to(q, axis).filter(|q| q.cols == x.cols)?),
            None => None,
        };
        Some((x, state, rest, query))
    });
    let prefix = Preprocessing::new(template.preprocessing.steps[..split].to_vec());
    let mut rest = match chain {
        Some((chain, groups)) => Rest::Chain {
            chain: chain.clone(),
            groups: groups.map(<[usize]>::to_vec),
        },
        None => Rest::Plain(Preprocessing::new(
            template.preprocessing.steps[split..].to_vec(),
        )),
    };
    let (prefix_fit, mut x_prefixed) = prefix.fit_transform(x, axis)?;
    let mut query_prefixed = match &options.query_x {
        Some(q) => {
            if q.cols != x.cols {
                return Err(Error::new(
                    "patworks:modelSelection:QueryX",
                    format!(
                        "QueryX width ({}) must match training X width ({}).",
                        q.cols, x.cols
                    ),
                ));
            }
            Some(prefix_fit.transform(q).map_err(Error::in_query)?)
        }
        None => None,
    };
    let mut state = State::input(x_prefixed.cols, prefix_fit.axis.as_deref());
    if let (Some((x, after, chain, query)), Rest::Chain { chain: whole, .. }) = (hoisted, &mut rest)
    {
        (x_prefixed, state, *whole) = (x, after, chain);
        if query.is_some() {
            query_prefixed = query;
        }
    }
    let context = Context {
        template,
        x: x_prefixed,
        raw_cols: x.cols,
        axis: prefix_fit.axis.clone(),
        state,
        rest,
    };

    let all: Vec<usize> = (0..n).collect();
    let (full_model, original) = context.fit(&all, y, k, k)?;
    let kept_columns: Vec<usize> = full_model
        .preprocessing
        .kept()
        .unwrap_or_default()
        .iter()
        .map(|&c| prefix_fit.kept[c])
        .collect();
    let feature_names = full_model.preprocessing.feature_names();
    let nvars = original.loadings.rows;

    // planBootstrapDraws
    let b = options.num_bootstraps;
    let extra = if template.kind == Kind::Pca {
        options
            .extra_components
            .min((n - 1).min(nvars).saturating_sub(k))
    } else {
        0
    };
    let wild = options.resample.is_wild();
    let (units, max_rows) = if options.resample == Resample::MovingBlock {
        ((n / block_length.unwrap()).max(2), n as f64)
    } else if let Some(g) = &options.groups {
        let units = g.iter().map(|c| c + 1).max().unwrap_or(0);
        let mut counts = vec![0usize; units];
        for &c in g {
            counts[c] += 1;
        }
        let biggest = counts.iter().copied().max().unwrap_or(0);
        // In f64: units x size need not fit a 32-bit usize.
        (
            units,
            if wild {
                n as f64
            } else {
                units as f64 * biggest as f64
            },
        )
    } else {
        (n, n as f64)
    };
    let jack_used = options.method == IntervalMethod::Bca
        && (options.jackknife == Jackknife::On
            || (options.jackknife == Jackknife::Auto && units <= 2000));
    let (method, fallback) = if options.method == IntervalMethod::Bca && !jack_used {
        (
            IntervalMethod::Bc,
            "jackknife disabled by explicit setting or automatic unit-count policy",
        )
    } else {
        (options.method, "")
    };
    let max_bytes = options.max_memory_mb * 1048576.0;
    let j_planned = if jack_used { units } else { 0 };
    let draw_bytes = 8.0 * (max_rows * b as f64 + n as f64 * j_planned as f64);
    if draw_bytes > max_bytes {
        return Err(Error::new(
            "patworks:modelSelection:MemoryLimit",
            format!(
                "Bootstrap draw indices exceed MaxMemoryMB before replicate arrays ({} MB needed, MaxMemoryMB {}).",
                megabytes(draw_bytes),
                options.max_memory_mb
            ),
        ));
    }
    // PATworks' estimate counts the replicate arrays; the address bound
    // (wasm32) counts every allocation that grows with the draws: see
    // `Footprint`. Before the draws are made it is checked only when
    // PATworks' own estimate (with the scores' multiplicity left out) would
    // pass, so that a run over both limits gets PATworks' message.
    let collect_oob = template.kind == Kind::Pls && !wild;
    let nonscore: f64 = quantities
        .iter()
        .filter(|q| **q != Quantity::Scores)
        .map(|q| {
            let (r, c, _) = quantity_values(&original, *q);
            r as f64 * c as f64
        })
        .sum();
    let wants_scores = quantities.contains(&Quantity::Scores);
    let jn_planned = if !jack_used {
        0
    } else if options.resample == Resample::MovingBlock {
        let count = n / block_length.unwrap();
        if count >= 2 {
            count
        } else {
            n
        }
    } else {
        units
    };
    let mut footprint = Footprint {
        draws: b as f64,
        jackknife: jn_planned as f64,
        n: n as f64,
        responses: y.map_or(1.0, |y| y.cols as f64),
        rows_per_draw: max_rows,
        k: k as f64,
        nonscore,
        scores: wants_scores,
        width: b as f64 * max_rows / n as f64,
        keep: options.keep_bootstraps,
        oob: collect_oob,
        query_rows: query_prefixed.as_ref().map_or(0.0, |q| q.rows as f64),
    };
    let patworks_estimate = |appearances: f64, width: f64, jn: f64| {
        let mut elements = nonscore * (b as f64 + jn);
        if wants_scores {
            elements += n as f64 * k as f64 * (width + jn) + 2.0 * k as f64 * appearances;
        }
        8.0 * (max_rows * b as f64 + n as f64 * jn) + 16.0 * elements
    };
    if let Some(limit) = options.address_limit_mb {
        let lower = patworks_estimate(b as f64 * max_rows, 0.0, jn_planned as f64);
        if lower <= max_bytes {
            check_address(footprint.bytes(), limit)?;
        }
    }
    let draws = draw_indices(
        n,
        b,
        options.groups.as_deref(),
        options.seed,
        jack_used,
        options.resample,
        block_length.unwrap_or(2),
    );
    let jn = draws.jackknife.len();
    let mut elements = 0.0;
    for q in &quantities {
        if *q != Quantity::Scores {
            let (r, c, _) = quantity_values(&original, *q);
            elements += r as f64 * c as f64 * (b as f64 + jn as f64);
        }
    }
    let mut total = 0usize;
    let mut max_count = 0usize;
    if wants_scores {
        let mut counts = vec![0usize; n];
        for rows in &draws.indices {
            for &r in rows {
                counts[r] += 1;
            }
            total += rows.len();
        }
        max_count = counts.iter().copied().max().unwrap_or(0);
        elements +=
            n as f64 * k as f64 * (max_count as f64 + jn as f64) + 2.0 * k as f64 * total as f64;
    }
    let estimated = draw_bytes + 16.0 * elements;
    if estimated > max_bytes {
        return Err(Error::new(
            "patworks:modelSelection:MemoryLimit",
            format!(
                "Estimated bootstrap/jackknife arrays exceed MaxMemoryMB ({} MB estimated, MaxMemoryMB {}).",
                megabytes(estimated),
                options.max_memory_mb
            ),
        ));
    }
    if let Some(limit) = options.address_limit_mb {
        footprint.jackknife = jn as f64;
        if wants_scores {
            footprint.rows_per_draw = total as f64 / b as f64;
            footprint.width = max_count as f64;
        }
        check_address(footprint.bytes(), limit)?;
    }

    // buildWorkerContext
    let (y_hat, residuals) = if template.kind == Kind::Pls && wild {
        let yh = full_model.predict(&context.x, context.groups_of(&all).as_deref())?;
        let r: Vec<f64> = y.unwrap().data.iter().zip(&yh.data).map(|(a, b)| a - b).collect();
        (yh.data, r)
    } else {
        (Vec::new(), Vec::new())
    };
    let reference_scores = &original.scores;

    let replicate = |rows: &[usize], wild_mult: Option<&[f64]>, oob: bool| -> Replicate {
        let run = || -> Result<Replicate> {
            let count = if template.kind == Kind::Pca {
                let c = (k + extra).min(rows.len().saturating_sub(1)).min(nvars);
                if c < k {
                    return Err(rank_deficient(
                        "A resample has too few rows for retained axes.",
                    ));
                }
                c
            } else {
                k
            };
            let y_rep: Option<Mat> = match (y, wild_mult) {
                // One multiplier for all responses of a row.
                (Some(y), Some(v)) => Some(Mat {
                    data: (0..y.data.len())
                        .map(|at| y_hat[at] + v[at / y.cols] * residuals[at])
                        .collect(),
                    ..*y
                }),
                (Some(y), None) => Some(y.select_rows(rows)),
                _ => None,
            };
            let (model, mut values) = context
                .fit(rows, y_rep.as_ref(), count, k)
                .map_err(|e| e.remap_rows(rows))?;
            if values.loadings.rows != nvars {
                return Err(Error::new(
                    "patworks:modelSelection:FeatureIdentity",
                    "A replicate modelled different variables than the full fit.",
                ));
            }
            let mut out = failed(k, &Error::new("", ""));
            if oob {
                let mut in_bag = vec![false; n];
                for &r in rows {
                    in_bag[r] = true;
                }
                let oob_rows: Vec<usize> = (0..n).filter(|&r| !in_bag[r]).collect();
                if !oob_rows.is_empty() {
                    out.oob_pred = model
                        .predict(
                            &context.x.select_rows(&oob_rows),
                            context.groups_of(&oob_rows).as_deref(),
                        )
                        .map_err(|e| e.remap_rows(&oob_rows))?
                        .data;
                    out.oob_rows = oob_rows;
                }
                if let Some(q) = &query_prefixed {
                    out.query_pred = model
                        .predict(q, options.query_groups.as_deref())
                        .map_err(Error::in_query)?
                        .data;
                }
            }
            // First appearance of each row: the scores Procrustes target.
            let mut seen = vec![false; n];
            let mut first = Vec::new();
            let mut positions = Vec::new();
            for (pos, &r) in rows.iter().enumerate() {
                if !seen[r] {
                    seen[r] = true;
                    first.push(r);
                    positions.push(pos);
                }
            }
            let t_ref = reference_scores.select_rows(&first);
            let t_rep = values.scores.select_rows(&positions);
            let (q, info) = align_latent_factors(
                &original.loadings,
                &values.loadings,
                options.alignment,
                Some(&t_ref),
                Some(&t_rep),
                options.procrustes_mode,
                options.allow_reflection,
            )?;
            values.loadings = matmul(&values.loadings, &q);
            values.scores = matmul(&values.scores, &q);
            if let Some(w) = &values.weights {
                values.weights = Some(matmul(w, &q));
            }
            // Keep only the requested quantities (bootstrapReplicateTask's
            // rmfield), so that replicates hold what the estimate counts.
            let wants = |q: Quantity| quantities.contains(&q);
            if !wants(Quantity::Loadings) {
                values.loadings = Mat::zeros(0, 0);
            }
            if !wants(Quantity::Weights) {
                values.weights = None;
            }
            if !wants(Quantity::Scores) {
                values.scores = Mat::zeros(0, 0);
            }
            if !wants(Quantity::Reg) {
                values.coef = Mat::zeros(0, 0);
            }
            if !wants(Quantity::Vip) {
                values.vip = Mat::zeros(0, 0);
            }
            out.values = Some(values);
            out.diagnostics = ReplicateDiagnostics {
                success: true,
                error_identifier: String::new(),
                message: String::new(),
                correlations_before: info.correlations_before,
                correlations_after: info.correlations_after,
                rotation_magnitude: info.rotation_magnitude,
                components_available: info.components_available as f64,
                reflection: info.reflection,
                rotation_determinant: info.rotation_determinant,
                alignment_objective_before: info.objective_before,
                alignment_objective_after: info.objective_after,
            };
            Ok(out)
        };
        run().unwrap_or_else(|e| failed(k, &e))
    };

    let outputs: Vec<Replicate> = (0..b)
        .map(|i| {
            replicate(
                &draws.indices[i],
                draws.wild.get(i).map(Vec::as_slice),
                collect_oob,
            )
        })
        .collect();
    let num_failed = outputs.iter().filter(|o| !o.diagnostics.success).count();
    if num_failed == b {
        let first = &outputs[0].diagnostics;
        return Err(Error::new(
            "patworks:modelSelection:AllReplicatesFailed",
            format!(
                "All {b} bootstrap replicates failed. First failure [{}]: {}",
                first.error_identifier, first.message
            ),
        ));
    }
    let mut warnings = Vec::new();
    if num_failed as f64 > 0.05 * b as f64 {
        warnings.push(format!(
            "{num_failed} of {b} bootstrap replicates failed; inspect diagnostics and per-element validCounts. (patworks:modelSelection:FailedReplicates)"
        ));
    }
    let jack_outputs: Vec<Replicate> = if jack_used {
        draws
            .jackknife
            .iter()
            .map(|rows| replicate(rows, None, false))
            .collect()
    } else {
        Vec::new()
    };
    let jack_failed = jack_outputs
        .iter()
        .filter(|o| !o.diagnostics.success)
        .count();

    // populateQuantityIntervals
    let mut blocks = Vec::new();
    let mut score_extras = None;
    for &q in &quantities {
        if q == Quantity::Scores {
            let (block, extras) = score_block(
                &original,
                &outputs,
                &draws,
                &jack_outputs,
                n,
                k,
                options.confidence,
                method,
                options.keep_bootstraps,
            );
            blocks.push((q, block));
            score_extras = Some(extras);
            continue;
        }
        let (rows, cols, orig) = quantity_values(&original, q);
        let d = rows * cols;
        let collect = |list: &[Replicate]| {
            let mut out = vec![f64::NAN; d * list.len()];
            for (i, o) in list.iter().enumerate() {
                if let Some(v) = &o.values {
                    let (_, _, data) = quantity_values(v, q);
                    out[i * d..(i + 1) * d].copy_from_slice(&data);
                }
            }
            out
        };
        let boot = collect(&outputs);
        let jack = collect(&jack_outputs);
        blocks.push((
            q,
            summarize_interval(
                &orig,
                rows,
                cols,
                &boot,
                b,
                &jack,
                jack_outputs.len(),
                options.confidence,
                method,
                options.keep_bootstraps,
            ),
        ));
    }

    let (oob, query) = if collect_oob {
        let (o, q) = oob_and_jackknife_plus(
            &outputs,
            y.unwrap(),
            &full_model,
            query_prefixed.as_ref(),
            options.query_groups.as_deref(),
            options.confidence,
        )?;
        (Some(o), q)
    } else {
        (None, None)
    };

    Ok(BootstrapResult {
        kind: template.kind,
        num_components: k,
        num_bootstraps: b,
        num_valid: b - num_failed,
        num_failed,
        confidence: options.confidence,
        requested_method: options.method,
        method,
        method_fallback: fallback,
        resample: options.resample,
        num_groups: draws.num_groups,
        block_length,
        seed: options.seed,
        resample_indices: draws.indices,
        alignment: options.alignment,
        procrustes_mode: options.procrustes_mode,
        allow_reflection: options.allow_reflection,
        extra_components: extra,
        quantities,
        kept_columns,
        feature_names,
        jackknife_used: jack_used,
        jackknife_num_fits: jn,
        jackknife_num_failed: jack_failed,
        jackknife_indices: draws.jackknife,
        diagnostics: outputs.into_iter().map(|o| o.diagnostics).collect(),
        variance_explained: original.variance_explained,
        blocks,
        score_extras,
        oob,
        query,
        warnings,
        estimated_array_mib: estimated / 1048576.0,
    })
}

/// Scores: in-bag appearances (with repeats) of every sample, pooled limits
/// and t-scaled reference limits (`collectScores` and the Scores branch of
/// `populateQuantityIntervals`).
#[allow(clippy::too_many_arguments)]
fn score_block(
    original: &Values,
    outputs: &[Replicate],
    draws: &Draws,
    jack_outputs: &[Replicate],
    n: usize,
    k: usize,
    confidence: f64,
    method: IntervalMethod,
    keep: bool,
) -> (Block, ScoreExtras) {
    // Appearances by row, in draw order within a row.
    let mut per_row: Vec<Vec<Vec<f64>>> = vec![Vec::new(); n];
    let mut pooled: Vec<Vec<f64>> = Vec::new();
    let mut inclusions = vec![0usize; n];
    for (o, rows) in outputs.iter().zip(&draws.indices) {
        let Some(v) = &o.values else { continue };
        for (pos, &r) in rows.iter().enumerate() {
            let s: Vec<f64> = v.scores.row(pos).to_vec();
            per_row[r].push(s.clone());
            pooled.push(s);
        }
        let mut seen = vec![false; n];
        for &r in rows {
            if !seen[r] {
                seen[r] = true;
                inclusions[r] += 1;
            }
        }
    }
    let any = outputs.iter().any(|o| o.values.is_some());
    let width = if any {
        per_row.iter().map(Vec::len).max().unwrap_or(0)
    } else {
        1
    };
    let d = n * k;
    let mut boot = vec![f64::NAN; d * width];
    for (r, list) in per_row.iter().enumerate() {
        for (w, s) in list.iter().enumerate() {
            for c in 0..k {
                boot[w * d + r * k + c] = s[c];
            }
        }
    }
    let jcount = jack_outputs.len();
    let mut jack = vec![f64::NAN; d * jcount];
    for (j, o) in jack_outputs.iter().enumerate() {
        if let Some(v) = &o.values {
            for (pos, &r) in draws.jackknife[j].iter().enumerate() {
                for c in 0..k {
                    jack[j * d + r * k + c] = v.scores.get(pos, c);
                }
            }
        }
    }
    let block = summarize_interval(
        &original.scores.data,
        n,
        k,
        &boot,
        width,
        &jack,
        jcount,
        confidence,
        method,
        keep,
    );
    let pooled_count = if any { pooled.len() } else { 1 };
    let mut pooled_flat = vec![f64::NAN; k * pooled_count];
    for (i, s) in pooled.iter().enumerate() {
        pooled_flat[i * k..(i + 1) * k].copy_from_slice(s);
    }
    let global = summarize_interval(
        &vec![0.0; k],
        1,
        k,
        &pooled_flat,
        pooled_count,
        &[],
        0,
        confidence,
        IntervalMethod::Percentile,
        false,
    );
    // t_{1-q, n-1} from I_x(nu/2, 1/2) = 2q.
    let q = ((1.0 - confidence) / 2.0).min((1.0 + confidence) / 2.0);
    let nu = n as f64 - 1.0;
    let beta = beta_inc_inv(2.0 * q, nu / 2.0, 0.5);
    let critical = (nu * (1.0 - beta) / beta).sqrt();
    let spread: Vec<f64> = (0..k)
        .map(|c| mean_std(&original.scores.column(c)).1)
        .collect();
    let extras = ScoreExtras {
        inclusion_replicate_counts: inclusions,
        global_lower: global.lower,
        global_upper: global.upper,
        global_counts: global.valid_counts,
        asymptotic_lower: spread.iter().map(|s| -s * critical).collect(),
        asymptotic_upper: spread.iter().map(|s| s * critical).collect(),
    };
    (block, extras)
}

/// `summarizeOOBAndJackknifePlus`: each response by itself, the RMSE the mean
/// over them.
fn oob_and_jackknife_plus(
    outputs: &[Replicate],
    y: &Mat,
    full: &FittedModel,
    query: Option<&Mat>,
    query_groups: Option<&[usize]>,
    confidence: f64,
) -> Result<(OobPrediction, Option<QueryPrediction>)> {
    let (n, q) = (y.rows, y.cols);
    let nominal = query
        .map(|qx| full.predict(qx, query_groups).map_err(Error::in_query))
        .transpose()?;
    let nq = nominal.as_ref().map(|m| m.rows);
    let each: Vec<ResponseSummary> = (0..q)
        .map(|c| summarize_response(outputs, &y.column(c), (c, q), nq, confidence))
        .collect();
    let rows = |rows: usize, of: &dyn Fn(&ResponseSummary) -> &[f64]| -> Vec<f64> {
        (0..rows * q).map(|at| of(&each[at % q])[at / q]).collect()
    };
    let counts = each[0].counts.clone();
    let valid: Vec<usize> = (0..n)
        .filter(|&i| counts[i] >= 1 && each.iter().all(|r| r.mean[i].is_finite()))
        .collect();
    let rmse_per_response: Vec<f64> = (0..q)
        .map(|c| {
            if valid.is_empty() {
                return f64::NAN;
            }
            (valid
                .iter()
                .map(|&i| (y.get(i, c) - each[c].mean[i]).powi(2))
                .sum::<f64>()
                / valid.len() as f64)
                .sqrt()
        })
        .collect();
    let out = OobPrediction {
        mean: rows(n, &|r| &r.mean),
        median: rows(n, &|r| &r.median),
        lower: rows(n, &|r| &r.lower),
        upper: rows(n, &|r| &r.upper),
        residuals: rows(n, &|r| &r.residuals),
        counts,
        rmse: rmse_per_response.iter().sum::<f64>() / q as f64,
        rmse_per_response,
    };
    let query = nominal.map(|nominal| QueryPrediction {
        bootstrap_mean: rows(nominal.rows, &|r| &r.query_mean),
        lower: rows(nominal.rows, &|r| &r.query_lower),
        upper: rows(nominal.rows, &|r| &r.query_upper),
        nominal: nominal.data,
        confidence,
    });
    Ok((out, query))
}

/// The out-of-bag predictions of one response, and its intervals for the
/// query spectra (empty without any).
#[derive(Default)]
struct ResponseSummary {
    mean: Vec<f64>,
    median: Vec<f64>,
    lower: Vec<f64>,
    upper: Vec<f64>,
    residuals: Vec<f64>,
    counts: Vec<usize>,
    query_mean: Vec<f64>,
    query_lower: Vec<f64>,
    query_upper: Vec<f64>,
}

/// Column `c` of the `q` that the predictions of `outputs` have; `y` its
/// references, `nq` the number of query spectra.
fn summarize_response(
    outputs: &[Replicate],
    y: &[f64],
    (c, q): (usize, usize),
    nq: Option<usize>,
    confidence: f64,
) -> ResponseSummary {
    let n = y.len();
    let b = outputs.len();
    // oob[i][draw] (NaN when not out of bag).
    let mut oob = vec![vec![f64::NAN; b]; n];
    let mut qt = vec![vec![f64::NAN; b]; nq.unwrap_or(0)];
    for (d, o) in outputs.iter().enumerate() {
        if o.diagnostics.success && !o.oob_rows.is_empty() {
            for (r, v) in o.oob_rows.iter().zip(o.oob_pred.chunks_exact(q)) {
                oob[*r][d] = v[c];
            }
            for (row, v) in qt.iter_mut().zip(o.query_pred.chunks_exact(q)) {
                row[d] = v[c];
            }
        }
    }
    let finite = |row: &[f64]| {
        row.iter()
            .copied()
            .filter(|v| v.is_finite())
            .collect::<Vec<f64>>()
    };
    let lo_p = (1.0 - confidence) / 2.0;
    let hi_p = 1.0 - lo_p;
    let mut out = ResponseSummary {
        mean: vec![f64::NAN; n],
        median: vec![f64::NAN; n],
        lower: vec![f64::NAN; n],
        upper: vec![f64::NAN; n],
        residuals: vec![f64::NAN; n],
        counts: vec![0; n],
        ..ResponseSummary::default()
    };
    for i in 0..n {
        let v = finite(&oob[i]);
        out.counts[i] = v.len();
        out.mean[i] = if v.is_empty() {
            f64::NAN
        } else {
            v.iter().sum::<f64>() / v.len() as f64
        };
        out.median[i] = median(&v);
        out.residuals[i] = y[i] - out.median[i];
        if !v.is_empty() {
            out.lower[i] = quantile7(&v, lo_p);
            out.upper[i] = quantile7(&v, hi_p);
        }
    }
    let Some(nq) = nq else { return out };
    out.query_mean = qt
        .iter()
        .map(|row| {
            let v = finite(row);
            if v.is_empty() {
                f64::NAN
            } else {
                v.iter().sum::<f64>() / v.len() as f64
            }
        })
        .collect();
    let mut lower = vec![f64::NAN; nq];
    let mut upper = vec![f64::NAN; nq];
    // mu_{-i}(x): median over the draws that left i out.
    let mut mu = vec![vec![f64::NAN; n]; nq];
    for i in 0..n {
        let draws: Vec<usize> = (0..b).filter(|&d| oob[i][d].is_finite()).collect();
        if draws.is_empty() {
            continue;
        }
        for (qi, row) in qt.iter().enumerate() {
            let v: Vec<f64> = draws
                .iter()
                .map(|&d| row[d])
                .filter(|v| !v.is_nan())
                .collect();
            mu[qi][i] = median(&v);
        }
    }
    let res: Vec<f64> = out.residuals.iter().map(|v| v.abs()).collect();
    let active: Vec<usize> = (0..n)
        .filter(|&i| (0..nq).all(|qi| mu[qi][i].is_finite()) && res[i].is_finite())
        .collect();
    if active.len() >= 2 {
        let (klo, khi) = jackknife_plus_ranks(active.len(), confidence);
        for qi in 0..nq {
            if klo < 1 {
                lower[qi] = f64::NEG_INFINITY;
                upper[qi] = f64::INFINITY;
                continue;
            }
            let mut lc: Vec<f64> = active.iter().map(|&i| mu[qi][i] - res[i]).collect();
            let mut uc: Vec<f64> = active.iter().map(|&i| mu[qi][i] + res[i]).collect();
            crate::sort::sort_f64(&mut lc);
            crate::sort::sort_f64(&mut uc);
            lower[qi] = lc[klo - 1];
            upper[qi] = uc[khi - 1];
        }
    }
    (out.query_lower, out.query_upper) = (lower, upper);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jackknife_plus_ranks_match_patworks_cases() {
        let cases = [
            (18, 95.0, 0, 0),
            (19, 95.0, 1, 19),
            (39, 95.0, 2, 38),
            (8, 90.0, 0, 0),
            (9, 90.0, 1, 9),
            (18, 90.0, 1, 18),
            (19, 90.0, 2, 18),
            (29, 90.0, 3, 27),
            (39, 90.0, 4, 36),
            (4, 80.0, 1, 4),
            (9, 80.0, 2, 8),
            (14, 80.0, 3, 12),
            (19, 80.0, 4, 16),
            (98, 99.0, 0, 0),
            (99, 99.0, 1, 99),
            (199, 99.0, 2, 198),
            (399, 99.75, 1, 399),
            (398, 99.75, 0, 0),
        ];
        for (n, c, lo, hi) in cases {
            assert_eq!(
                jackknife_plus_ranks(n, c / 100.0),
                (lo, hi),
                "n = {n}, C = {c}"
            );
        }
    }

    /// The nominal prediction of the model on all rows marks its error as one
    /// about the query spectra, as the replicates do. The public routes reach
    /// this only when a replicate predicts a query row and the full model does
    /// not, so the summary is called directly, with no replicate.
    #[test]
    fn a_query_row_that_only_the_full_model_refuses_is_named_as_a_query_row() {
        let (n, p) = (8, 6);
        let data = (0..n * p).map(|k| ((k * k) as f64 * 0.7).sin() + 3.0).collect();
        let x = Mat::new(n, p, data).unwrap();
        let y = one_column((0..n).map(|i| (i as f64 * 1.3).cos()).collect());
        let snv = crate::json::Value::parse(r#"[{"step": "SNV"}]"#).unwrap();
        let steps = Preprocessing::from_json(&snv).unwrap();
        let template = Template { kind: Kind::Pls, preprocessing: steps.clone(), components: 1, scale: false, algorithm: PlsAlgorithm::Ikpls1 };
        let mut query = x.select_rows(&[0, 1, 2]);
        let context = Context { template: &template, x, raw_cols: p, axis: None, state: State::input(p, None), rest: Rest::Plain(steps) };
        let all: Vec<usize> = (0..n).collect();
        let (full, _) = context.fit(&all, Some(&y), 1, 1).unwrap();
        let summary = |query: &Mat| oob_and_jackknife_plus(&[], &y, &full, Some(query), None, 0.95);
        assert!(summary(&query).unwrap().1.unwrap().nominal.iter().all(|v| v.is_finite()));
        query.row_mut(2).fill(2.0);
        let e = summary(&query).unwrap_err();
        assert_eq!((e.id, e.row), ("patworks:preprocessing:FlatSpectrum", None));
        assert!(e.message.contains("query row 2 (counted from 0)"), "{}", e.message);
    }

    #[test]
    fn proper_procrustes_undoes_a_sign_flip() {
        // alignLatentFactors: orthonormal basis times diag(3, 2, 1), the
        // replicate with component 2 negated.
        let basis = [
            [0.1, 0.5, -0.2],
            [0.3, -0.1, 0.4],
            [-0.2, 0.3, 0.1],
            [0.4, 0.2, 0.3],
            [0.5, -0.4, 0.0],
            [0.2, 0.1, -0.5],
            [-0.3, 0.2, 0.2],
            [0.1, 0.4, 0.3],
            [0.0, -0.3, 0.4],
            [0.3, 0.2, -0.1],
        ];
        let raw = Mat::new(10, 3, basis.iter().flatten().copied().collect()).unwrap();
        let svd = svd_econ(&raw);
        let mut reference = svd.u.clone();
        for i in 0..10 {
            for (a, s) in [3.0, 2.0, 1.0].iter().enumerate() {
                reference.data[i * 3 + a] *= s;
            }
        }
        let mut replicate = reference.clone();
        for i in 0..10 {
            replicate.data[i * 3 + 1] *= -1.0;
        }
        for mode in [
            ProcrustesMode::Loadings,
            ProcrustesMode::Scores,
            ProcrustesMode::Both,
        ] {
            let (q, info) = align_latent_factors(
                &reference,
                &replicate,
                Alignment::Procrustes,
                Some(&reference),
                Some(&replicate),
                mode,
                false,
            )
            .unwrap();
            let expect = [1.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 1.0];
            for (a, b) in q.data.iter().zip(expect) {
                assert!((a - b).abs() < 1e-12, "{mode:?}: {:?}", q.data);
            }
            assert!((info.rotation_determinant - 1.0).abs() < 1e-12);
            assert!(info.objective_after < 1e-20);
        }
        let (q, _) = align_latent_factors(
            &reference,
            &replicate,
            Alignment::Procrustes,
            None,
            None,
            ProcrustesMode::Loadings,
            true,
        )
        .unwrap();
        assert!((q.get(1, 1) + 1.0).abs() < 1e-12);
    }

    #[test]
    fn quantile7_interpolates() {
        let v = [4.0, 1.0, 3.0, 2.0];
        assert_eq!(quantile7(&v, 0.5), 2.5);
        assert_eq!(quantile7(&v, 0.0), 1.0);
        assert!((norm_cdf(1.959963984540054) - 0.975).abs() < 1e-15);
        assert!((norm_cdf(-1.959963984540054) - 0.025).abs() < 1e-15);
    }
}

//! `patworks.doe.designSpaceMC`: over a grid of one or two factors, the
//! Monte Carlo probability that every response of the fitted surfaces meets
//! its specification (ICH Q8 design space; Peterson 2004, J. Qual. Technol.
//! 36, 139-153).
//!
//! The probability is a Bayesian posterior one under the noninformative
//! prior, limits included. Each draw takes the residual (co)variance and the
//! coefficients from their posterior; one draw serves the whole grid. Mode
//! "predictive" adds the error of one future run, new at every grid point;
//! "mean" does not (the variance is still drawn). Hence, with leverage h:
//!
//! - one response of a model, or the independent fallback: Student t with
//!   DFE degrees of freedom, scale `s sqrt(1 + h)` or `s sqrt(h)`;
//! - q responses of one model: each is t with `DFE - q + 1` degrees of
//!   freedom and scale `sqrt((1 + h) S_jj / (DFE - q + 1))` (or with h), S
//!   the residual sums of squares and products. Adding a response to a model
//!   thus lowers the confidence in the others.
//!
//! **Same method, other draws than PATworks.** MATLAB draws with `randn` on
//! `patworks.internal.mcStreams`' `mrg32k3a` stream; neither that generator's
//! seeding nor MATLAB's Ziggurat tables are published, so this port cannot
//! reproduce the draws and does not try. It uses `mt19937ar` uniforms and the
//! Marsaglia polar method ([`RandomState`], NumPy's legacy
//! `standard_normal`). With B draws a probability P has the standard error
//! `sqrt(P (1 - P) / B)`: 0.004 at P = 0.9 and the default 5,000 draws.
//! Seeds 0 and 5489 give the same draws (`mt19937ar`'s rule in MATLAB), so
//! comparing these two says nothing about the Monte Carlo error.
//!
//! PATworks holds grid x draws arrays; here one draw is made at a time and
//! only counts and sums are kept. The order of the draws: for each draw, for
//! each model, either per response (independent) DFE normals for the
//! chi-square, the coefficients' normals, then in predictive mode one per
//! feasible grid point; or (joint) the Bartlett factor's chi-squares, its
//! normals below the diagonal column by column, then per response the
//! coefficients' normals and the grid's.
//!
//! Grid rows are in MATLAB's order: the second factor fastest.

use crate::augment::RandomState;
use crate::d_optimal::divide_by_r;
use crate::design::{check_values, Schema};
use crate::discriminant::cholesky_lower;
use crate::doe::{model_matrix, FactorKind, Model, ResponseSurface};
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::registration::linspace;

/// Most values one call may simulate, draws x sum over responses of (grid
/// points + DFE + model terms). This port's limit (minutes in WebAssembly).
pub const MAX_WORK: f64 = 2e9;

fn err(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// A fitted surface with what its model matrix needs.
#[derive(Clone, Debug)]
pub struct SurfaceModel {
    pub schema: Schema,
    pub model: Model,
    pub terms: Option<Vec<Vec<f64>>>,
    pub surface: ResponseSurface,
}

/// A factor by its 1-based index or its name.
#[derive(Clone, Debug, PartialEq)]
pub enum FactorRef {
    Index(f64),
    Name(String),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Setting {
    Number(f64),
    Label(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct DesignSpaceOptions {
    pub plot_factors: Option<Vec<FactorRef>>,
    pub fixed_values: Vec<(String, Setting)>,
    pub grid_size: usize,
    pub num_simulations: usize,
    /// A future run ("predictive") rather than the process mean ("mean").
    pub predictive: bool,
    pub min_probability: f64,
    pub response_names: Option<Vec<String>>,
    /// 0 and 5489 give the same draws.
    pub seed: u32,
}

impl Default for DesignSpaceOptions {
    fn default() -> Self {
        DesignSpaceOptions {
            plot_factors: None,
            fixed_values: Vec::new(),
            grid_size: 41,
            num_simulations: 5000,
            predictive: true,
            min_probability: 0.90,
            response_names: None,
            seed: 2300,
        }
    }
}

/// `designSpaceMC`'s result. Matrices have one row per grid point (second
/// factor fastest) and one column per response.
#[derive(Clone, Debug, PartialEq)]
pub struct DesignSpace {
    pub joint_probability: Vec<f64>,
    pub marginal_probability: Mat,
    pub in_design_space: Vec<bool>,
    /// Share of all grid points, those outside the mixture region included.
    pub design_space_fraction: f64,
    /// The first grid row with the largest joint probability.
    pub best: usize,
    /// 0-based plotted factors.
    pub plot_factors: Vec<usize>,
    pub axis1: Vec<f64>,
    /// Empty with one plotted factor.
    pub axis2: Vec<f64>,
    /// Physical settings (category: 1-based level index). A row outside the
    /// mixture region holds the first feasible row's settings, as upstream.
    pub grid: Mat,
    pub feasible: Vec<bool>,
    /// NaN where not feasible.
    pub mean_predictions: Mat,
    pub prediction_sd: Mat,
    pub response_names: Vec<String>,
    /// Mean, smallest and largest marginal probability over the grid.
    pub compliance: Vec<[f64; 3]>,
    /// Identifier and text.
    pub warnings: Vec<(&'static str, String)>,
}

/// How the responses of one model are drawn.
enum Law {
    /// `sqrt(DFE s^2)` of each response.
    Independent(Vec<f64>),
    /// Lower Cholesky factor of the residual SSCP matrix.
    Joint(Mat),
}

struct Part {
    law: Law,
    dof: usize,
    /// Feasible grid rows of the model matrix times `inv(R)`.
    projection: Mat,
    /// Feasible rows x responses.
    predicted: Mat,
}

/// The simulation in steps; [`design_space`] runs it in one call.
pub struct DesignSpaceRun {
    options: DesignSpaceOptions,
    stream: RandomState,
    parts: Vec<Part>,
    specs: Vec<[f64; 2]>,
    plot_factors: Vec<usize>,
    axis1: Vec<f64>,
    axis2: Vec<f64>,
    grid: Mat,
    feasible: Vec<bool>,
    names: Vec<String>,
    warnings: Vec<(&'static str, String)>,
    done: usize,
    /// Per feasible point: draws with every response in specification.
    joint: Vec<u32>,
    /// Feasible points x responses: draws in specification, sum and sum of
    /// squares of the deviations from the prediction.
    inside: Vec<u32>,
    sum: Vec<f64>,
    squares: Vec<f64>,
}

fn plot_factors(schema: &Schema, wanted: &Option<Vec<FactorRef>>) -> Result<Vec<usize>> {
    let id = "patworks:doe:InvalidPlotFactors";
    let numeric = |k: &usize| !matches!(schema.factors[*k].kind, FactorKind::Categorical(_));
    let found: Vec<usize> = match wanted {
        Some(list) if !list.is_empty() => {
            let mut found = Vec::new();
            for r in list {
                let k = match r {
                    FactorRef::Index(v) if *v >= 1.0 && v.fract() == 0.0 => Some(*v as usize - 1),
                    FactorRef::Index(_) => None,
                    FactorRef::Name(name) => schema.factors.iter().position(|f| f.name == *name),
                };
                match k {
                    Some(k) if k < schema.len() && !found.contains(&k) => found.push(k),
                    _ => return Err(err(
                        id,
                        "PlotFactors must name distinct schema factors, by name or 1-based index.",
                    )),
                }
            }
            found
        }
        _ => (0..schema.len()).filter(numeric).take(2).collect(),
    };
    if found.is_empty() || found.len() > 2 || !found.iter().all(numeric) {
        return Err(err(
            id,
            "PlotFactors must specify one or two numeric factors.",
        ));
    }
    Ok(found)
}

/// `closeMixtures`: the free factors of each mixture group share what the
/// others leave of 1, in proportion to the middle of their bounds. Returns
/// the points where every mixture factor stays in its bounds.
fn close_mixtures(schema: &Schema, grid: &mut Mat, given: &[bool]) -> Vec<bool> {
    let mut feasible = vec![true; grid.rows];
    let tolerance = 1e-10;
    for members in schema.mixture_groups() {
        let free: Vec<usize> = members.iter().copied().filter(|&k| !given[k]).collect();
        let bounds = |k: usize| schema.factors[k].bounds;
        let middle = |k: usize| (bounds(k)[0] + bounds(k)[1]) / 2.0;
        // Positive: every upper bound lies above a lower bound of at least 0.
        let middles: f64 = free.iter().map(|&k| middle(k)).sum();
        for (i, ok) in feasible.iter_mut().enumerate() {
            let row = grid.row_mut(i);
            let total: f64 = members.iter().filter(|&&k| given[k]).map(|&k| row[k]).sum();
            for &k in &free {
                row[k] = (1.0 - total) * (middle(k) / middles);
            }
            let sum: f64 = members.iter().map(|&k| row[k]).sum();
            *ok &= (sum - 1.0).abs() <= tolerance
                && members.iter().all(|&k| {
                    let [low, high] = bounds(k);
                    row[k] >= low - tolerance && row[k] <= high + tolerance
                });
        }
    }
    feasible
}

/// Physical settings of `from` with the categories numbered as in `to`.
fn renumber(from: &Schema, to: &Schema, grid: &Mat) -> Result<Mat> {
    let mut out = grid.clone();
    for (k, (a, b)) in from.factors.iter().zip(&to.factors).enumerate() {
        let level = |v: f64| match (&a.kind, &b.kind) {
            (FactorKind::Categorical(x), FactorKind::Categorical(y)) => {
                let index = x
                    .get(v as usize - 1)
                    .and_then(|l| y.iter().position(|m| m == l));
                index.map(|i| (i + 1) as f64).ok_or_else(|| {
                    err(
                        "patworks:doe:FactorLevel",
                        "An unknown category was supplied.",
                    )
                })
            }
            (FactorKind::Categorical(_), _) => Err(err(
                "patworks:doe:FactorBounds",
                "Numeric settings must be finite columns in physical bounds.",
            )),
            (_, FactorKind::Categorical(_)) => Err(err(
                "patworks:doe:FactorLevel",
                "Categorical settings must be text labels.",
            )),
            _ => Ok(v),
        };
        for i in 0..grid.rows {
            out.row_mut(i)[k] = level(grid.get(i, k))?;
        }
    }
    Ok(out)
}

/// Largest absolute column sum.
fn one_norm(m: &Mat) -> f64 {
    (0..m.cols)
        .map(|j| m.column(j).iter().map(|v| v.abs()).sum())
        .fold(0.0, f64::max)
}

/// `residualFactor`: the lower Cholesky factor of the residual SSCP matrix;
/// `None` when it is singular (a zero column, or a reciprocal condition of
/// the correlations below 1e-12; exact here, LAPACK's estimate in MATLAB) or
/// there are fewer degrees of freedom than responses.
fn residual_factor(surface: &ResponseSurface, dof: usize) -> Option<Mat> {
    let e = &surface.residuals;
    let q = e.cols;
    if dof < q {
        return None;
    }
    let columns: Vec<Vec<f64>> = (0..q).map(|j| e.column(j)).collect();
    let scale: Vec<f64> = columns.iter().map(|c| dot(c, c).sqrt()).collect();
    if scale.iter().any(|s| !(s.is_finite() && *s > 0.0)) {
        return None;
    }
    let mut correlation = Mat::zeros(q, q);
    let mut sscp = Mat::zeros(q, q);
    let target: Vec<f64> = surface
        .residual_variance
        .iter()
        .map(|v| (dof as f64 * v).sqrt())
        .collect();
    for a in 0..q {
        for b in 0..q {
            let r = if a == b {
                1.0
            } else {
                dot(&columns[a], &columns[b]) / (scale[a] * scale[b])
            };
            correlation.data[a * q + b] = r;
            sscp.data[a * q + b] = r * (target[a] * target[b]);
        }
    }
    let l = cholesky_lower(&correlation)?;
    // inv(L) by forward substitution; inv(L L') = inv(L)' inv(L).
    let mut inverse = Mat::zeros(q, q);
    for j in 0..q {
        for i in j..q {
            let unit = if i == j { 1.0 } else { 0.0 };
            let known: f64 = (j..i).map(|k| l.get(i, k) * inverse.get(k, j)).sum();
            inverse.data[i * q + j] = (unit - known) / l.get(i, i);
        }
    }
    let columns: Vec<Vec<f64>> = (0..q).map(|j| inverse.column(j)).collect();
    let mut precision = Mat::zeros(q, q);
    for a in 0..q {
        for b in 0..q {
            precision.data[a * q + b] = dot(&columns[a], &columns[b]);
        }
    }
    let rcond = 1.0 / (one_norm(&correlation) * one_norm(&precision));
    if !(rcond >= 1e-12) {
        return None;
    }
    cholesky_lower(&sscp)
}

/// `sum(randn(dof, 1).^2)`, at least `realmin`.
fn chi_square(stream: &mut RandomState, dof: usize) -> f64 {
    let mut sum = 0.0;
    for _ in 0..dof {
        let z = stream.standard_normal();
        sum += z * z;
    }
    sum.max(f64::MIN_POSITIVE)
}

/// One `K` with `K K' ~ inverse Wishart(L L', dof)`: `K = L / A'` with A the
/// Bartlett factor of a standard Wishart (Bartlett 1933).
fn inverse_wishart_factor(stream: &mut RandomState, l: &Mat, dof: usize) -> Mat {
    let q = l.rows;
    let mut a = Mat::zeros(q, q);
    for i in 0..q {
        a.data[i * q + i] = chi_square(stream, dof - i).sqrt();
    }
    for j in 0..q {
        for i in j + 1..q {
            a.data[i * q + j] = stream.standard_normal();
        }
    }
    // Each row k of K solves k A' = l, that is A k' = l'.
    let mut k = Mat::zeros(q, q);
    for r in 0..q {
        for i in 0..q {
            let known: f64 = (0..i).map(|m| a.get(i, m) * k.get(r, m)).sum();
            k.data[r * q + i] = (l.get(r, i) - known) / a.get(i, i);
        }
    }
    k
}

impl DesignSpaceRun {
    /// `specs`: `[LSL, USL]` per response, models one after the other;
    /// infinite for none.
    pub fn new(
        models: &[SurfaceModel],
        specs: &[[f64; 2]],
        options: DesignSpaceOptions,
    ) -> Result<DesignSpaceRun> {
        let o = &options;
        if !(5..=251).contains(&o.grid_size) {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "GridSize must be 5 to 251.",
            ));
        }
        if o.num_simulations < 100 || o.num_simulations > u32::MAX as usize {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThanOrEqual",
                "NumSimulations must be at least 100.",
            ));
        }
        if !(o.min_probability > 0.0 && o.min_probability < 1.0) {
            return Err(err(
                "MATLAB:validators:mustBeGreaterThan",
                "MinProbability must be between 0 and 1 (exclusive).",
            ));
        }
        let Some(first) = models.first() else {
            return Err(err(
                "patworks:doe:InvalidModels",
                "Supply a ResponseSurfaceModel or a nonempty list of them.",
            ));
        };
        if specs.iter().any(|[low, high]| !(low < high)) {
            return Err(err(
                "patworks:doe:InvalidSpecs",
                "SPECS must be an M-by-2 [LSL, USL] matrix with LSL < USL (-Inf/+Inf allowed).",
            ));
        }
        let schema = &first.schema;
        let responses: usize = models.iter().map(|m| m.surface.coefficients.cols).sum();
        if specs.len() != responses {
            return Err(err(
                "patworks:doe:SpecCountMismatch",
                format!(
                    "SPECS has {} rows, but supplied models contain {responses} total responses.",
                    specs.len()
                ),
            ));
        }
        for (m, model) in models.iter().enumerate() {
            if model.surface.dfe < 1 {
                return Err(err(
                    "patworks:doe:InsufficientDFE",
                    format!("Model {} has zero residual degrees of freedom; posterior uncertainty requires DFE >= 1.", m + 1),
                ));
            }
            let names = |s: &Schema| s.factors.iter().map(|f| f.name.clone()).collect::<Vec<_>>();
            if names(&model.schema) != names(schema) {
                return Err(err(
                    "patworks:doe:SchemaMismatch",
                    "All ResponseSurfaceModel objects must share identical FactorSchema names.",
                ));
            }
        }
        let names = match &o.response_names {
            Some(names) if !names.is_empty() => names.clone(),
            _ => (1..=responses).map(|k| format!("CQA {k}")).collect(),
        };
        if names.len() != responses {
            return Err(err(
                "patworks:doe:ResponseNames",
                format!("ResponseNames must have one label per CQA ({responses})."),
            ));
        }
        let plotted = plot_factors(schema, &o.plot_factors)?;
        let g = o.grid_size;
        let axis = |k: usize| {
            let [low, high] = schema.factors[k].bounds;
            linspace(low, high, g)
        };
        let axis1 = axis(plotted[0]);
        let axis2 = plotted.get(1).map_or(Vec::new(), |&k| axis(k));
        let inner = axis2.len().max(1);

        // Settings of the factors that are not plotted.
        let mut given = vec![false; schema.len()];
        let mut row: Vec<f64> = schema
            .factors
            .iter()
            .map(|f| match f.kind {
                FactorKind::Categorical(_) => 1.0,
                _ => 0.5 * (f.bounds[0] + f.bounds[1]),
            })
            .collect();
        for (name, setting) in &o.fixed_values {
            let refused = |why: &str| {
                Err(err(
                    "patworks:doe:FixedValues",
                    format!("FixedValues: \"{name}\" {why}."),
                ))
            };
            let Some(k) = schema.factors.iter().position(|f| f.name == *name) else {
                return refused("is not a factor of the schema");
            };
            if plotted.contains(&k) {
                return refused("is a plotted factor");
            }
            if given[k] {
                return refused("is given twice");
            }
            given[k] = true;
            row[k] = match (setting, &schema.factors[k].kind) {
                (Setting::Label(label), FactorKind::Categorical(levels)) => {
                    match levels.iter().position(|l| l == label) {
                        Some(level) => (level + 1) as f64,
                        None => {
                            return Err(err(
                                "patworks:doe:FactorLevel",
                                "An unknown category was supplied.",
                            ))
                        }
                    }
                }
                (Setting::Number(v), FactorKind::Continuous | FactorKind::Mixture(_)) => *v,
                (Setting::Number(_), _) => return refused("needs one of its labels"),
                (Setting::Label(_), _) => return refused("needs a number"),
            };
        }
        plotted.iter().for_each(|&k| given[k] = true);
        let mut grid = Mat {
            rows: g * inner,
            cols: schema.len(),
            data: row.repeat(g * inner),
        };
        for i in 0..grid.rows {
            let r = grid.row_mut(i);
            r[plotted[0]] = axis1[i / inner];
            if let Some(&k) = plotted.get(1) {
                r[k] = axis2[i % inner];
            }
        }
        let feasible = close_mixtures(schema, &mut grid, &given);
        let Some(placeholder) = feasible.iter().position(|f| *f) else {
            return Err(err(
                "patworks:doe:InfeasibleMixture",
                "No grid point satisfies the mixture sum and bounds; pass FixedValues for the mixture factors.",
            ));
        };
        let inside = grid.row(placeholder).to_vec();
        let mut rows = Vec::with_capacity(grid.rows);
        for (i, ok) in feasible.iter().enumerate() {
            if *ok {
                rows.push(i);
            } else {
                grid.row_mut(i).copy_from_slice(&inside);
            }
        }
        let points = grid.select_rows(&rows);

        let work: f64 = models
            .iter()
            .map(|m| {
                let c = &m.surface.coefficients;
                c.cols as f64 * (points.rows as f64 + m.surface.dfe as f64 + c.rows as f64)
            })
            .sum::<f64>()
            * o.num_simulations as f64;
        if work > MAX_WORK {
            return Err(err(
                "patworks:doe:TooLarge",
                format!("{work:.2e} simulated values (grid points x draws x responses); at most {MAX_WORK:.0e} are allowed. Use a smaller GridSize or NumSimulations."),
            ));
        }
        check_values("The simulated grid", points.rows as f64, responses)?;
        let mut parts = Vec::new();
        let mut warnings = Vec::new();
        for (m, model) in models.iter().enumerate() {
            let surface = &model.surface;
            let (terms, q) = (surface.coefficients.rows, surface.coefficients.cols);
            check_values("The grid's model matrix", points.rows as f64, terms)?;
            let coded = model
                .schema
                .encode(&renumber(schema, &model.schema, &points)?)?;
            let factors = model.schema.model_factors();
            let x = model_matrix(&coded, &factors, model.model, model.terms.as_deref())?.matrix;
            if x.cols != terms {
                return Err(err(
                    "patworks:doe:DesignCovariance",
                    format!(
                        "The model's R factor does not match its {} model terms.",
                        x.cols
                    ),
                ));
            }
            let mut predicted = Mat::zeros(x.rows, q);
            for i in 0..x.rows {
                for r in 0..q {
                    predicted.data[i * q + r] = (0..terms)
                        .map(|j| x.get(i, j) * surface.coefficients.get(j, r))
                        .sum();
                }
            }
            let dof = surface.dfe as usize;
            let joint = (q > 1).then(|| residual_factor(surface, dof)).flatten();
            if q > 1 && joint.is_none() {
                warnings.push((
                    "patworks:doe:IndependentResponses",
                    format!("Model {}: the residual covariance of its {q} responses is singular or DFE < {q}; its responses are drawn independently.", m + 1),
                ));
            }
            let nu = if joint.is_some() { dof - q + 1 } else { dof };
            if nu <= 2 {
                let what = if nu == 1 { "mean and SD" } else { "SD" };
                warnings.push((
                    "patworks:doe:UndefinedSpread",
                    format!("Model {}: the simulated predictions follow a t distribution with {nu} degrees of freedom, whose {what} do not exist; the reported values change with the seed. The probabilities are valid.", m + 1),
                ));
            }
            let law = match joint {
                Some(l) => Law::Joint(l),
                None => Law::Independent(
                    surface
                        .residual_variance
                        .iter()
                        .map(|s2| (dof as f64 * s2).sqrt())
                        .collect(),
                ),
            };
            parts.push(Part {
                law,
                dof,
                projection: divide_by_r(&x, &surface.r_factor),
                predicted,
            });
        }
        let cells = points.rows * responses;
        Ok(DesignSpaceRun {
            stream: RandomState::new(o.seed),
            parts,
            specs: specs.to_vec(),
            plot_factors: plotted,
            axis1,
            axis2,
            grid,
            feasible,
            names,
            warnings,
            done: 0,
            joint: vec![0; points.rows],
            inside: vec![0; cells],
            sum: vec![0.0; cells],
            squares: vec![0.0; cells],
            options,
        })
    }

    /// Finished draws over all draws.
    pub fn progress(&self) -> f64 {
        self.done as f64 / self.options.num_simulations as f64
    }

    /// Make up to `draws` more draws (at least one); true when all are made.
    /// The result does not depend on the size of the steps.
    pub fn step(&mut self, draws: usize) -> bool {
        let until = self
            .options
            .num_simulations
            .min(self.done.saturating_add(draws.max(1)));
        let responses = self.specs.len();
        let points = self.joint.len();
        let stream = &mut self.stream;
        let mut ok = vec![true; points];
        let mut common = vec![0.0; points];
        let mut deviation = vec![0.0; points * responses];
        while self.done < until {
            self.done += 1;
            deviation.fill(0.0);
            let mut offset = 0;
            for part in &self.parts {
                let q = part.predicted.cols;
                let joint = match &part.law {
                    Law::Joint(l) => Some(inverse_wishart_factor(stream, l, part.dof)),
                    Law::Independent(_) => None,
                };
                let mut z = vec![0.0; part.projection.cols];
                for k in 0..q {
                    let sigma = match &part.law {
                        Law::Independent(root) => root[k] / chi_square(stream, part.dof).sqrt(),
                        Law::Joint(_) => 0.0,
                    };
                    z.iter_mut().for_each(|v| *v = stream.standard_normal());
                    for (i, c) in common.iter_mut().enumerate() {
                        *c = dot(part.projection.row(i), &z);
                    }
                    if self.options.predictive {
                        common
                            .iter_mut()
                            .for_each(|c| *c += stream.standard_normal());
                    }
                    for (row, c) in deviation.chunks_exact_mut(responses).zip(&common) {
                        match &joint {
                            Some(factor) => {
                                for r in 0..q {
                                    row[offset + r] += c * factor.get(r, k);
                                }
                            }
                            None => row[offset + k] = c * sigma,
                        }
                    }
                }
                offset += q;
            }
            ok.fill(true);
            let mut offset = 0;
            for part in &self.parts {
                let q = part.predicted.cols;
                for (i, ok) in ok.iter_mut().enumerate() {
                    for r in 0..q {
                        let cell = i * responses + offset + r;
                        let d = deviation[cell];
                        let y = part.predicted.get(i, r) + d;
                        let [low, high] = self.specs[offset + r];
                        let inside = y >= low && y <= high;
                        *ok &= inside;
                        self.inside[cell] += u32::from(inside);
                        self.sum[cell] += d;
                        self.squares[cell] += d * d;
                    }
                }
                offset += q;
            }
            for (count, ok) in self.joint.iter_mut().zip(&ok) {
                *count += u32::from(*ok);
            }
        }
        self.done == self.options.num_simulations
    }

    pub fn finish(mut self) -> DesignSpace {
        self.step(usize::MAX);
        let responses = self.specs.len();
        let n = self.feasible.len();
        let draws = self.options.num_simulations as f64;
        let mut joint = vec![0.0; n];
        let mut marginal = Mat::zeros(n, responses);
        let mut mean = Mat {
            rows: n,
            cols: responses,
            data: vec![f64::NAN; n * responses],
        };
        let mut sd = mean.clone();
        for (point, i) in (0..n).filter(|&i| self.feasible[i]).enumerate() {
            joint[i] = self.joint[point] as f64 / draws;
            let predicted = self.parts.iter().flat_map(|p| p.predicted.row(point));
            for (r, y) in predicted.enumerate() {
                let cell = point * responses + r;
                let (sum, squares) = (self.sum[cell], self.squares[cell]);
                marginal.row_mut(i)[r] = self.inside[cell] as f64 / draws;
                mean.row_mut(i)[r] = y + sum / draws;
                let variance = (squares - sum * sum / draws) / (draws - 1.0);
                sd.row_mut(i)[r] = variance.max(0.0).sqrt();
            }
        }
        let inside: Vec<bool> = joint
            .iter()
            .map(|p| *p >= self.options.min_probability)
            .collect();
        let best = (1..n).fold(0, |b, i| if joint[i] > joint[b] { i } else { b });
        let compliance = (0..responses)
            .map(|r| {
                let c = marginal.column(r);
                [
                    c.iter().sum::<f64>() / n as f64,
                    c.iter().copied().fold(f64::INFINITY, f64::min),
                    c.iter().copied().fold(0.0, f64::max),
                ]
            })
            .collect();
        DesignSpace {
            design_space_fraction: inside.iter().filter(|v| **v).count() as f64 / n as f64,
            joint_probability: joint,
            marginal_probability: marginal,
            in_design_space: inside,
            best,
            plot_factors: self.plot_factors,
            axis1: self.axis1,
            axis2: self.axis2,
            grid: self.grid,
            feasible: self.feasible,
            mean_predictions: mean,
            prediction_sd: sd,
            response_names: self.names,
            compliance,
            warnings: self.warnings,
        }
    }
}

/// `patworks.doe.designSpaceMC(MODELS, SPECS, ...)` in one call.
pub fn design_space(
    models: &[SurfaceModel],
    specs: &[[f64; 2]],
    options: DesignSpaceOptions,
) -> Result<DesignSpace> {
    Ok(DesignSpaceRun::new(models, specs, options)?.finish())
}

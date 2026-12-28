//! A fitted calibration as standalone Python source, with the checks that
//! travel with it. Port (first cut: PLS, PCR, MLR, PCA and support vector
//! pipelines, Python only)
//! of `patworks.io.exportModel` and `patworks.io.exportBundle` with their
//! internal `exportPlan`, `exportDomain`, `emitPython` and
//! `bundleVerifier`.
//!
//! The fitted transforms stay separate stages, as in PATworks: combining
//! intercepts can lose small offsets in spectra measured on a large
//! baseline. The preprocessing stages come from
//! [`crate::preprocess::portable`], the model's two from [`model_stages`].
//!
//! [`Domain`] holds the applicability limits of `CalibrationX`: the latent
//! maps and aggregate limits only, never a calibration row. New rows and
//! probes never enter the limits. By default the T2 and Q limits are those
//! the engine applies to a new sample ([`LimitMethod`]).
//!
//! The source contains numbers and fixed text only. No name, label or other
//! text of the data can reach it. The one text taken here is the unit of the
//! axis, for a program that checks it ([`Schema`]): it is written as the
//! hexadecimal digits of its bytes, so that it is data and never code. So are
//! the names of the classes of a classifier ([`Program::of_classes`]).

mod corrections;
mod filters;
pub mod kernel;
mod polynomials;
mod python;
mod rows;
mod whittaker;

use crate::baselines::Reweighting;
use crate::error::{Error, Result};
use crate::influence::{check_agreement, eps_of};
use crate::json::Value;
use crate::latent_diagnostics::{cohort, geometry};
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::outliers::{check_confidence, linear_percentile, HotellingT2, Latent, QResiduals};
use crate::pca::Pca;
use crate::pls::Pls;
use crate::pls2::Pls2;
use crate::preprocess::portable::{invalid, Divisor, Stage};
use crate::snv::constant_to_rounding;
use crate::svd::svd_econ;

/// The model at the end of an exported pipeline.
#[derive(Clone, Copy)]
pub enum Final<'a> {
    Pls(&'a Pls),
    /// Several responses, one output for each in their order.
    Pls2(&'a Pls2),
    Pcr(&'a crate::pcr::Pcr),
    Mlr(&'a crate::mlr::Mlr),
    /// A PCA: one score for each component, the program's operation is
    /// `transform` ([`Program::of_scores`]).
    Pca(&'a crate::pca_model::PcaModel),
}

/// The model's centring (and scaling) and its linear map.
pub fn model_stages(model: Final) -> Result<[Stage; 2]> {
    let (center, scale, linear) = match model {
        Final::Pca(m) => return crate::preprocess::portable::component_scores(m),
        Final::Pls(m) => (
            m.x_mean.clone(),
            m.x_std.clone(),
            Stage::Linear {
                bias: vec![m.y_mean],
                gain: vec![m.y_std],
                coef: m.component_coefficients.row(m.num_components - 1).to_vec(),
            },
        ),
        Final::Pls2(m) => {
            let coefficients = &m.component_coefficients[m.num_components - 1];
            (
                m.x_mean.clone(),
                m.x_std.clone(),
                Stage::Linear {
                    bias: m.y_mean.clone(),
                    gain: m.y_std.clone(),
                    coef: (0..coefficients.cols)
                        .flat_map(|k| coefficients.column(k))
                        .collect(),
                },
            )
        }
        Final::Pcr(m) => (
            m.x_mean.clone(),
            vec![1.0; m.x_mean.len()],
            Stage::Linear {
                bias: vec![m.y_mean],
                gain: vec![1.0],
                coef: m.coef.clone(),
            },
        ),
        Final::Mlr(m) => (
            m.x_mean.clone(),
            vec![1.0; m.x_mean.len()],
            Stage::Linear {
                bias: vec![m.y_mean],
                gain: vec![1.0],
                coef: m.coef.clone(),
            },
        ),
    };
    Ok([Stage::Scale { center, scale }.checked()?, linear.checked()?])
}

// ------------------------------------------------------------------ domain

/// Where the T² and Q limits of an export come from (PATworks'
/// `LimitMethod`). The leverage limit is a percentile with either.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LimitMethod {
    /// Those of a new sample: the F prediction limit of [`HotellingT2`] and
    /// the Jackson-Mudholkar limit of [`QResiduals`].
    Parametric,
    /// The percentile of the calibration rows' own distances.
    Percentile,
}

impl LimitMethod {
    pub fn name(self) -> &'static str {
        match self {
            LimitMethod::Parametric => "parametric",
            LimitMethod::Percentile => "percentile",
        }
    }

    /// The rules of the T², Q and leverage limits.
    pub fn rules(self) -> [&'static str; 3] {
        const PERCENTILE: &str = "calibration-percentile";
        match self {
            LimitMethod::Parametric => ["F-prediction", "Jackson-Mudholkar", PERCENTILE],
            LimitMethod::Percentile => [PERCENTILE; 3],
        }
    }

    fn interpretation(self) -> &'static str {
        match self {
            LimitMethod::Parametric => "A flag requests review. The T2 and Q limits are those PATworks applies to new samples; they assume normal scores and residuals. The leverage limit is a calibration percentile.",
            LimitMethod::Percentile => "A flag requests review. Calibration percentiles give no future coverage guarantee.",
        }
    }
}

/// The T² and Q limits of a new sample, or the refusal where one is
/// undefined (PATworks `parametricLimits`).
fn parametric_limits(model: Latent, x: &Mat, confidence: f64) -> Result<[f64; 2]> {
    let refuse = |message: String| Err(Error::new("patworks:io:ExportLimit", message));
    if matches!(model, Latent::Pcr(m) if !m.options.fit_intercept) {
        return refuse("The parametric T2 limit needs centred scores, which a PCR with fitIntercept: false does not have. Refit with fitIntercept: true, or use limitMethod: \"percentile\".".into());
    }
    let (n, a) = (x.rows, model.num_components());
    let components = format!("{a} component{}", if a == 1 { "" } else { "s" });
    let t2 = HotellingT2::fit(model, confidence)?;
    let informative = t2.informative.iter().filter(|v| **v).count();
    if informative != a {
        return refuse(format!("The parametric T2 limit counts {informative} of the {components}; the others have no score variance. Fit fewer components, or use limitMethod: \"percentile\"."));
    }
    if !t2.prediction_limit.is_finite() {
        return refuse(format!("The parametric T2 limit is undefined for {n} calibration rows and {components}. Fit fewer components or use more calibration rows."));
    }
    let [q, ..] = QResiduals::limits(model, x, confidence)?;
    if !q.is_finite() || q <= 0.0 {
        return refuse(format!("The parametric Q limit is undefined: the {components} leave{} no residual variation in the {n} calibration rows. Fit fewer components or use more calibration rows.", if a == 1 { "s" } else { "" }));
    }
    Ok([t2.prediction_limit, q])
}

/// The applicability limits of a latent model (PATworks `exportDomain`).
#[derive(Clone, Debug)]
pub struct Domain {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// Columns of the projection and the loadings, one after another.
    pub projection: Vec<f64>,
    pub loadings: Vec<f64>,
    pub score_scale: Vec<f64>,
    pub center: Vec<f64>,
    /// V / S of the centred scores, by columns.
    pub leverage_map: Vec<f64>,
    /// T², Q and leverage.
    pub limits: [f64; 3],
    pub limit_method: LimitMethod,
    pub components: usize,
    pub rows: usize,
    pub confidence: f64,
    pub t2_definition: &'static str,
    /// T², Q and leverage of the calibration rows, for [`Program::check`]
    /// only: they are not exported.
    calibration: Vec<[f64; 3]>,
}

/// The verification columns after the prediction, in order.
pub const VERIFICATION_COLUMNS: [&str; 10] = [
    "T2",
    "Q",
    "Leverage",
    "T2Limit",
    "QLimit",
    "LeverageLimit",
    "T2Flag",
    "QFlag",
    "LeverageFlag",
    "OutsideDomain",
];

const UNSTABLE: &str =
    "The full latent path is unstable. Fit fewer components before exporting diagnostics.";

impl Domain {
    /// The limits from the calibration rows `x` (model input, in fit order)
    /// at `confidence`, by `limit_method`, and the ten verification columns
    /// of each row of `probes` (model input; may have no rows).
    pub fn new(
        model: Latent,
        x: &Mat,
        confidence: f64,
        limit_method: LimitMethod,
        probes: &Mat,
    ) -> Result<(Domain, Vec<[f64; 10]>)> {
        check_confidence(confidence)?;
        let (stored, definition) = match model {
            Latent::Pls(Pls { x_scores, .. }) | Latent::Pls2(Pls2 { x_scores, .. }) => (x_scores, "Native PLS raw score squares divided by fitted training-score variances (N-1 divisor, as HotellingT2), at the model origin."),
            Latent::Pca(Pca { x_scores, .. }) => (x_scores, "Fitted PCA score sample eigenvalues about the fitted predictor origin."),
            Latent::Pcr(m) if m.options.fit_intercept => (&m.x_scores, "Fitted PCA score sample eigenvalues about the fitted predictor origin."),
            Latent::Pcr(m) => (&m.x_scores, "Quadratic zero-origin score distance using fitted uncentered singular-value second moments /(n-1); not centered-covariance Hotelling inference."),
        };
        let (n, a) = (x.rows, stored.cols);
        if n != stored.rows || a == 0 || n <= a {
            return Err(Error::new("patworks:io:ExportCalibration",
                "Supply the original fitting rows in training order, with more rows than fitted factors.",
            ));
        }
        let g = geometry(model);
        if a != g.count || g.valid.iter().any(|v| !v) {
            return Err(Error::new("patworks:io:ExportDomain", UNSTABLE));
        }
        let calibration = cohort(x, &g)?;
        let last = a - 1;
        let (t2, q) = (calibration.t2.column(last), calibration.q.column(last));
        let every = [&calibration.t2, &calibration.q];
        if every.iter().any(|m| m.data.iter().any(|v| !v.is_finite())) {
            return Err(Error::new("patworks:io:ExportDomain", UNSTABLE));
        }
        let scores = calibration.scores;
        check_agreement(
            &scores.data,
            &stored.data,
            a,
            n.max(g.origin.len()),
            "The calibration rows must reproduce every training score in the fitted order. If these are the rows of the fit, in that order, the scores are too ill-conditioned for domain checks (such as a small signal on a large baseline): fit fewer components, subtract the baseline before fitting, or export without calibration.",
        )?;
        // h = 1/n + || (score - centre) V / S ||^2, from the centred scores
        // themselves: the normal equations are neither formed nor inverted.
        let center = scores.column_means();
        let mut centred = scores.clone();
        for i in 0..n {
            for (v, c) in centred.row_mut(i).iter_mut().zip(&center) {
                *v -= c;
            }
        }
        let svd = svd_econ(&centred);
        if svd.s.len() < a || svd.s[last] <= n.max(a) as f64 * eps_of(svd.s[0]) {
            return Err(Error::new(
                "patworks:io:ExportDomain",
                "Centred fitted scores are rank deficient.",
            ));
        }
        let mut leverage_map = Vec::with_capacity(a * a);
        for j in 0..a {
            leverage_map.extend((0..a).map(|i| svd.v.get(i, j) / svd.s[j]));
        }
        let leverage_of = |t: &[f64]| {
            1.0 / n as f64
                + (0..a)
                    .map(|j| {
                        (0..a)
                            .map(|i| (t[i] - center[i]) * leverage_map[j * a + i])
                            .sum::<f64>()
                            .powi(2)
                    })
                    .sum::<f64>()
        };
        let leverage: Vec<f64> = (0..n).map(|i| leverage_of(scores.row(i))).collect();
        let [t2_limit, q_limit] = match limit_method {
            LimitMethod::Parametric => parametric_limits(model, x, confidence)?,
            LimitMethod::Percentile => [&t2, &q].map(|v| linear_percentile(v, confidence)),
        };
        let limits = [t2_limit, q_limit, linear_percentile(&leverage, confidence)];
        if leverage_map.iter().chain(&limits).any(|v| !v.is_finite()) {
            return Err(Error::new(
                "patworks:io:ExportDomain",
                "Nonfinite leverage map or calibration limits.",
            ));
        }
        // An independent thin QR value of the leverage: R' w = t - centre.
        let columns: Vec<Vec<f64>> = (0..a).map(|j| centred.column(j)).collect();
        let r = Qr::new(&columns).r_by_rows();
        let independent = |t: &[f64]| {
            let mut w = vec![0.0; a];
            for j in 0..a {
                let partial: f64 = (0..j).map(|k| r[k * a + j] * w[k]).sum();
                w[j] = (t[j] - center[j] - partial) / r[j * a + j];
            }
            1.0 / n as f64 + w.iter().map(|v| v * v).sum::<f64>()
        };
        let calibration = (0..n)
            .map(|i| [t2[i], q[i], independent(scores.row(i))])
            .collect();
        let mut reference = Vec::with_capacity(probes.rows);
        if probes.rows > 0 {
            let test = cohort(probes, &g)?;
            for i in 0..probes.rows {
                let t = test.scores.row(i);
                let h = independent(t);
                let calculated = leverage_of(t);
                if !h.is_finite() || (h - calculated).abs() > 1e-10 * (1.0 + h.abs()) {
                    return Err(Error::new(
                        "patworks:io:ExportDomain",
                        "Leverage is numerically unstable on these probes.",
                    ));
                }
                let metrics = [test.t2.get(i, last), test.q.get(i, last), h];
                if metrics.iter().any(|v| !v.is_finite()) {
                    return Err(Error::new(
                        "patworks:io:ExportDomain",
                        "Probe distances exceed the finite numeric range.",
                    ));
                }
                // A distance at its limit to rounding gives a flag that
                // another program may round the other way.
                let size: f64 = probes
                    .row(i)
                    .iter()
                    .zip(&g.origin)
                    .map(|(v, c)| (v - c).powi(2))
                    .sum();
                let floor = [0.0, size * (64.0 * f64::EPSILON).powi(2), 0.0];
                let mut row = [0.0; 10];
                for k in 0..3 {
                    if (metrics[k] - limits[k]).abs() <= 1e-9 * limits[k].abs() + floor[k] {
                        return Err(Error::new("patworks:io:ExportProbes",
                            format!(
                                "Probe row {i} (0-based) lies on the {} limit to rounding, so its flag cannot be verified. Choose another probe, or export without calibration.",
                                VERIFICATION_COLUMNS[k]
                            ),
                        ));
                    }
                    row[k] = metrics[k];
                    row[3 + k] = limits[k];
                    row[6 + k] = f64::from(u8::from(metrics[k] > limits[k]));
                    row[9] = row[9].max(row[6 + k]);
                }
                reference.push(row);
            }
        }
        let by_columns = |m: &Mat| (0..a).flat_map(|j| m.column(j)).collect::<Vec<f64>>();
        Ok((
            Domain {
                mean: g.origin.clone(),
                scale: g.scale.clone(),
                projection: by_columns(&g.projection),
                loadings: by_columns(&g.loadings),
                score_scale: g.scales.clone(),
                center,
                leverage_map,
                limits,
                limit_method,
                components: a,
                rows: n,
                confidence,
                t2_definition: definition,
                calibration,
            },
            reference,
        ))
    }

    /// PATworks' `Domain` summary of the report and the manifest.
    pub fn summary(&self) -> Value {
        let text = |s: &str| Value::String(s.into());
        Value::Object(vec![
            ("Components".into(), Value::Number(self.components as f64)),
            ("CalibrationRows".into(), Value::Number(self.rows as f64)),
            ("Confidence".into(), Value::Number(self.confidence)),
            ("LimitMethod".into(), text(self.limit_method.name())),
            ("T2Limit".into(), Value::Number(self.limits[0])),
            ("QLimit".into(), Value::Number(self.limits[1])),
            ("LeverageLimit".into(), Value::Number(self.limits[2])),
            ("T2LimitRule".into(), text(self.limit_method.rules()[0])),
            ("QLimitRule".into(), text(self.limit_method.rules()[1])),
            (
                "LeverageLimitRule".into(),
                text(self.limit_method.rules()[2]),
            ),
            (
                "QUnits".into(),
                text("Squared original estimator-input units after fitted preprocessing"),
            ),
            ("T2Definition".into(), text(self.t2_definition)),
            (
                "Interpretation".into(),
                text(self.limit_method.interpretation()),
            ),
        ])
    }
}

// ------------------------------------------------------------------ program

/// What a program asks of the axis of each row (PATworks' `FeatureSchema`,
/// for the two of its fields that a dataset has): the calibration's
/// coordinates in the calibration's order, and its unit.
#[derive(Clone, Debug)]
pub struct Schema {
    axis: Vec<f64>,
    unit: Option<String>,
    tolerance: f64,
    reorder: bool,
}

impl Schema {
    /// `reorder`: put the channels of a row in the calibration's order by
    /// their coordinates; else another order is another axis and is refused.
    pub fn new(
        axis: Vec<f64>,
        unit: Option<String>,
        tolerance: f64,
        reorder: bool,
    ) -> Result<Schema> {
        let mut sorted = axis.clone();
        crate::sort::sort_f64(&mut sorted);
        let clear = |w: &[f64]| w[1] - w[0] > 2.0 * tolerance;
        let numbers = axis.iter().all(|v| v.is_finite());
        if !(numbers && tolerance.is_finite() && tolerance >= 0.0 && sorted.windows(2).all(clear)) {
            return Err(Error::new(
                "patworks:io:FeatureAxis",
                "Axis coordinates are duplicate or ambiguous at this tolerance.",
            ));
        }
        if unit.as_deref() == Some("") {
            return Err(Error::new(
                "patworks:io:FeatureUnits",
                "The unit of the axis must be nonempty text.",
            ));
        }
        Ok(Schema {
            axis,
            unit,
            tolerance,
            reorder,
        })
    }

    fn python(&self) -> String {
        let unit = self.unit.as_ref().map_or("None".to_string(), |unit| {
            format!("bytes.fromhex('{}').decode('utf-8')", digits(unit))
        });
        python::SCHEMA
            .replace("@AXIS@", &list(&self.axis))
            .replace("@UNIT@", &unit)
            .replace("@TOL@", &format!("{:?}", self.tolerance))
            .replace("@REORDER@", if self.reorder { "True" } else { "False" })
    }

    /// The files of a bundle whose header is not the calibration's, with the
    /// refusal each has to meet ("" for none).
    fn header_checks(&self) -> Vec<(&'static str, &'static str)> {
        let wrong = match self.unit {
            Some(_) => "FeatureUnits",
            None => "MissingFeatureMetadata",
        };
        let mut checks = vec![("invalid-header.tsv", wrong)];
        if self.axis.len() > 1 {
            checks.push((
                "reversed.tsv",
                if self.reorder { "" } else { "FeatureAxis" },
            ));
        }
        checks
    }
}

/// Put the outputs of a second sum over kernels behind those of the first: every
/// row that either has among its centres once, with the coefficient 0 where an
/// output does without it (each machine has support vectors of its own).
fn gather(
    centers: &mut Vec<f64>,
    coef: &mut Vec<f64>,
    outputs: usize,
    rows: &[f64],
    own: &[f64],
    more: usize,
) {
    if centers == rows {
        coef.extend(own);
        return;
    }
    let (m, n) = (coef.len() / outputs, own.len() / more);
    // (A machine without a support vector has no row to tell the width by.)
    let width = (centers.len() + rows.len()) / (m + n).max(1);
    let bits = |row: &[f64]| row.iter().map(|v| v.to_bits()).collect::<Vec<u64>>();
    let mut place = std::collections::HashMap::new();
    for k in 0..m {
        place
            .entry(bits(&centers[k * width..(k + 1) * width]))
            .or_insert(k);
    }
    let mut all = m;
    let at: Vec<usize> = (0..n)
        .map(|k| {
            let row = &rows[k * width..(k + 1) * width];
            *place.entry(bits(row)).or_insert_with(|| {
                centers.extend(row);
                all += 1;
                all - 1
            })
        })
        .collect();
    let mut joined = vec![0.0; all * (outputs + more)];
    for j in 0..outputs {
        joined[j * all..j * all + m].copy_from_slice(&coef[j * m..(j + 1) * m]);
    }
    for j in 0..more {
        for (k, &to) in at.iter().enumerate() {
            joined[(outputs + j) * all + to] += own[j * n + k];
        }
    }
    *coef = joined;
}

/// The stages of one model with every output of `models`, each of one output
/// (or more) of its own on the same scaled rows: what PCR, MLR, LS-SVM and SVR
/// learn of several responses.
pub fn joined(models: Vec<Vec<Stage>>) -> Result<Vec<Stage>> {
    let differ = || invalid("The models of the responses do not share their rows.");
    let mut models = models.into_iter();
    let mut all = models.next().ok_or_else(differ)?;
    for own in models {
        let ([scaling, model], [same, next]) = (&mut all[..], &own[..]) else {
            return Err(differ());
        };
        if scaling != same {
            return Err(differ());
        }
        match (model, next) {
            (
                Stage::Linear { bias, gain, coef },
                Stage::Linear {
                    bias: b,
                    gain: g,
                    coef: c,
                },
            ) => {
                bias.extend(b);
                gain.extend(g);
                coef.extend(c);
            }
            (
                Stage::Kernel {
                    spec,
                    centers,
                    coef,
                    bias,
                    gain,
                    mean,
                },
                Stage::Kernel {
                    spec: s,
                    centers: rows,
                    coef: c,
                    bias: b,
                    gain: g,
                    mean: m,
                },
            ) if spec == s => {
                gather(centers, coef, bias.len(), rows, c, b.len());
                bias.extend(b);
                gain.extend(g);
                mean.extend(m);
            }
            _ => return Err(differ()),
        }
    }
    Ok(all)
}

/// An exportable calibration: the stages of the whole pipeline on rows of
/// `width` values. The last two are the model's, unless it is fitted
/// preprocessing alone ([`Program::of_steps`]).
#[derive(Clone, Debug)]
pub struct Program {
    pub width: usize,
    pub stages: Vec<Stage>,
    /// None: rows are positional, as PATworks' without a FeatureSchema.
    schema: Option<Schema>,
    /// The outputs are the scores of a PCA, not predictions.
    scores: bool,
    /// The outputs are the decision values of these classes.
    classes: Option<Vec<String>>,
    /// The outputs are the preprocessed row: no model follows the steps.
    spectra: bool,
}

/// Whether `stage` begins a step of the pipeline: the ends that are set to 0
/// and the projection of a PCA belong to the stage before them.
fn begins(stage: &Stage) -> bool {
    !matches!(
        stage,
        Stage::Zero(_) | Stage::Linear { .. } | Stage::Kernel { .. } | Stage::Votes(_)
    )
}

/// The place of the model's own stages at the end of `stages`: its scaling,
/// and its outputs, linear or by a kernel. (A vote may follow them.)
fn model_of(stages: &[Stage]) -> Option<usize> {
    let vote = usize::from(matches!(stages.last(), Some(Stage::Votes(_))));
    let at = stages.len().checked_sub(2 + vote)?;
    let known = matches!(stages[at], Stage::Scale { .. })
        && matches!(stages[at + 1], Stage::Linear { .. } | Stage::Kernel { .. });
    known.then_some(at)
}

/// Python's `math.fsum`: the exact sum, rounded once, so that a check here
/// and the one on the receiving computer see the same numbers. Not finite
/// where `fsum` raises.
fn sum(values: impl Iterator<Item = f64> + Clone) -> f64 {
    // The running sum and the sum of its rounding errors, which `error`
    // bounds: enough unless the exact sum lies next to a half-way case.
    let (mut total, mut lost, mut size, mut count) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    for v in values.clone() {
        let next = total + v;
        let part = next - total;
        let slip = (total - (next - part)) + (v - part);
        lost += slip;
        size += slip.abs();
        count += 1.0;
        total = next;
    }
    let rounded = total + lost;
    let error = (lost - (rounded - total)).abs() + 2.0 * count * f64::EPSILON * size;
    let near = f64::from_bits(rounded.to_bits().saturating_sub(1));
    if size == 0.0 && rounded.is_finite() {
        // Python's sum of negative zeros is 0.0, as this one.
        return total;
    }
    if rounded != 0.0 && 2.0 * error < (rounded - near).abs() {
        return rounded;
    }
    exact_sum(values)
}

/// Shewchuk's partial sums, as `math.fsum` keeps them.
fn exact_sum(values: impl Iterator<Item = f64>) -> f64 {
    // Nonoverlapping, in increasing magnitude.
    let mut partials: Vec<f64> = Vec::with_capacity(8);
    for mut x in values {
        let mut kept = 0;
        for k in 0..partials.len() {
            let mut y = partials[k];
            if x.abs() < y.abs() {
                std::mem::swap(&mut x, &mut y);
            }
            let high = x + y;
            let low = y - (high - x);
            if low != 0.0 {
                partials[kept] = low;
                kept += 1;
            }
            x = high;
        }
        if !x.is_finite() {
            return f64::NAN;
        }
        partials.truncate(kept);
        partials.push(x);
    }
    let Some(mut high) = partials.pop() else {
        return 0.0;
    };
    let mut low = 0.0;
    while let Some(y) = partials.pop() {
        let x = high;
        high = x + y;
        low = y - (high - x);
        if low != 0.0 {
            break;
        }
    }
    // Half-way cases round to even by what is left below.
    if let Some(next) = partials.last() {
        if (low < 0.0 && *next < 0.0) || (low > 0.0 && *next > 0.0) {
            let y = low * 2.0;
            let x = high + y;
            if y == x - high {
                high = x;
            }
        }
    }
    high
}

/// The largest absolute value.
fn largest(values: impl Iterator<Item = f64>) -> f64 {
    values.fold(0.0, |m, v| m.max(v.abs()))
}

fn flat(row: &[f64], deviation: &[f64]) -> Option<f64> {
    let scale = deviation.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if scale == 0.0 || constant_to_rounding(row) {
        return None;
    }
    let sd = scale * (sum(deviation.iter().map(|v| (v / scale).powi(2))) / row.len() as f64).sqrt();
    let largest = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    (sd > 1e-12 * largest).then_some(sd)
}

/// Rounding made visible: a fixed sequence of random signs, each times one
/// rounding (`f64::EPSILON`) of the size it is given.
struct Noise(u64);

impl Noise {
    fn one(&mut self, size: f64) -> f64 {
        // xorshift64; the top bit is the sign.
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        f64::EPSILON * if self.0 >> 63 == 0 { size } else { -size }
    }
}

/// A sum as the exported program computes it. With `noise`, moved by what a
/// running sum of these terms can lose: its roundings add up at random.
fn total(values: impl Iterator<Item = f64> + Clone, noise: &mut Option<Noise>) -> f64 {
    let exact = sum(values.clone());
    match noise {
        None => exact,
        Some(noise) => {
            let (count, size) = values.fold((0.0f64, 0.0), |(n, s), v| (n + 1.0, s + v.abs()));
            exact + noise.one(size * (1.0 + count.sqrt() / 8.0))
        }
    }
}

/// How many values `stage` makes of `p`.
fn width_after(stage: &Stage, p: usize) -> usize {
    match stage {
        Stage::Select(c) => c.len(),
        Stage::Local { starts, .. } => starts.len(),
        Stage::Bands {
            bands, measures, ..
        } => bands.len() * measures.len(),
        Stage::Window {
            indices, kernel, ..
        } => indices.len() + 1 - kernel.len(),
        // (the last one, or the scores of a PCA before the model)
        Stage::Linear { bias, .. } | Stage::Kernel { bias, .. } => bias.len(),
        Stage::Votes(classes) => *classes,
        _ => p,
    }
}

/// How a [`Stage::Wavelet`] shrinks.
fn shrinkage(stage: &Stage) -> filters::Shrinkage {
    let Stage::Wavelet {
        levels,
        mirror,
        each,
        soft,
        fixed,
        ..
    } = *stage
    else {
        unreachable!("a wavelet stage")
    };
    filters::Shrinkage {
        levels,
        mirror,
        each,
        soft,
        fixed,
    }
}

/// Whether `stage` does the engine's operations in the engine's order, because
/// it solves or decides something: on the same row it finds the same bits.
fn computes_the_engines_bits(stage: &Stage) -> bool {
    matches!(
        stage,
        Stage::Smooth { .. }
            | Stage::Baseline { .. }
            | Stage::Spline { .. }
            | Stage::Median { .. }
            | Stage::Hampel { .. }
            | Stage::TopHat { .. }
            | Stage::Snip { log: false, .. }
            | Stage::Hull
            | Stage::Bands { .. }
            | Stage::Wavelet { .. }
    )
}

/// `stage` on one row; `None` where it refuses it. With `noise`, every sum
/// and every value it computes is rounded at random; what it only copies
/// stays exact.
///
/// `same`: whether `x` has the bits that the engine has at this place, as a row
/// has that nothing has computed on yet. A stage that then computes the
/// engine's bits is not rounded, and leaves `same` as it is.
fn apply_one(
    stage: &Stage,
    x: &[f64],
    same: &mut bool,
    noise: &mut Option<Noise>,
) -> Option<Vec<f64>> {
    use crate::preprocess::portable::Map;
    let copies = matches!(
        stage,
        Stage::Select(_) | Stage::Zero(_) | Stage::Impute(_) | Stage::Map(Map::Clip | Map::Abs)
    );
    let solves = computes_the_engines_bits(stage);
    if *same && noise.is_some() && (copies || solves) {
        return apply_one(stage, x, same, &mut None);
    }
    *same &= copies || solves;
    let p = x.len();
    let mut out: Vec<f64> = match stage {
        Stage::Snv => {
            let mean = total(x.iter().map(|v| v / p as f64), noise);
            let deviation: Vec<f64> = x.iter().map(|v| v - mean).collect();
            let sd = flat(x, &deviation)?;
            deviation.iter().map(|v| v / sd).collect()
        }
        Stage::Select(columns) => return Some(columns.iter().map(|&j| x[j]).collect()),
        Stage::Zero(columns) => {
            let mut out = x.to_vec();
            columns.iter().for_each(|&j| out[j] = 0.0);
            return Some(out);
        }
        Stage::Scale { center, scale } => x
            .iter()
            .zip(center)
            .zip(scale)
            .map(|((v, c), s)| (v - c) / s)
            .collect(),
        Stage::Impute(fill) => {
            return Some(
                x.iter()
                    .zip(fill)
                    .map(|(v, f)| if v.is_nan() { *f } else { *v })
                    .collect(),
            )
        }
        Stage::Window {
            indices,
            kernel,
            edges,
        } => {
            let w = kernel.len();
            let half = edges.len() / (2 * w);
            let count = indices.len() + 1 - w;
            if !indices.contains(&0) && constant_to_rounding(x) {
                // Smoothing weights sum to 1, derivative weights to 0.
                return Some(vec![x[0] * sum(kernel.iter().copied()).round(); count]);
            }
            let padded: Vec<f64> = indices
                .iter()
                .map(|&i| if i == 0 { 0.0 } else { x[i - 1] })
                .collect();
            let mut dot = |a: &[f64], b: &[f64]| total(a.iter().zip(b).map(|(a, b)| a * b), noise);
            (0..count)
                .map(|j| {
                    if j < half {
                        dot(&x[..w], &edges[j * w..(j + 1) * w])
                    } else if j >= count - half {
                        let e = half + j - (count - half);
                        dot(&x[p - w..], &edges[e * w..(e + 1) * w])
                    } else {
                        dot(&padded[j..j + w], kernel)
                    }
                })
                .collect()
        }
        Stage::Scatter {
            weights,
            reference,
            basis,
        } => {
            let used = x.iter().zip(weights).filter(|(_, w)| **w != 0.0);
            for values in [x, &used.map(|(v, _)| *v).collect::<Vec<f64>>()] {
                let mean = sum(values.iter().map(|v| v / values.len() as f64));
                flat(
                    values,
                    &values.iter().map(|v| v - mean).collect::<Vec<f64>>(),
                )?;
            }
            let z: Vec<f64> = x.iter().zip(weights).map(|(v, w)| v * w).collect();
            let (operator, terms) = basis.split_at(basis.len() / 2);
            let products =
                |of: &'_ [f64]| z.iter().zip(of).map(|(a, b)| a * b).collect::<Vec<f64>>();
            let coefficients: Vec<f64> = operator
                .chunks(p)
                .map(|of| total(products(of).into_iter(), noise))
                .collect();
            let slope = coefficients[*reference];
            let own = &operator[reference * p..(reference + 1) * p];
            let size = sum(products(own).into_iter().map(f64::abs));
            if slope.abs() <= p as f64 * f64::EPSILON * size {
                return None;
            }
            let at = |j: usize| {
                coefficients
                    .iter()
                    .enumerate()
                    .map(move |(k, c)| c * terms[k * p + j])
            };
            (0..p)
                .map(|j| {
                    // (MSC has one term beside the reference, which is 1: no rounding)
                    let baseline = match coefficients.len() {
                        2 => sum(at(j)),
                        _ => total(at(j), noise),
                    };
                    (x[j] - baseline) / slope
                })
                .collect()
        }
        Stage::Project { weights, loadings } => {
            let scores: Vec<f64> = weights
                .chunks(p)
                .map(|w| total(x.iter().zip(w).map(|(v, w)| v * w), noise))
                .collect();
            let at = |j: usize| scores.iter().zip(loadings[j..].iter().step_by(p));
            let left: Vec<f64> = (0..p)
                .map(|j| x[j] - total(at(j).map(|(t, v)| t * v), noise))
                .collect();
            let size = largest(x.iter().copied());
            if largest(left.iter().copied()) <= p as f64 * f64::EPSILON * size {
                return Some(vec![0.0; p]);
            }
            left
        }
        Stage::Filter {
            mean,
            weights,
            loadings,
            sequential,
            restore,
        } => {
            let whole: Vec<f64> = x.iter().zip(mean).map(|(v, m)| v - m).collect();
            let mut left = whole.clone();
            for (weights, loadings) in weights.chunks(p).zip(loadings.chunks(p)) {
                let of = if *sequential { &left } else { &whole };
                let score = total(of.iter().zip(weights).map(|(v, w)| v * w), noise);
                for (v, w) in left.iter_mut().zip(loadings) {
                    *v -= score * w;
                    if let Some(noise) = noise {
                        *v += noise.one(score * w);
                    }
                }
            }
            if *restore {
                left.iter_mut().zip(mean).for_each(|(v, m)| *v += m);
            }
            left
        }
        Stage::MinMax {
            scale,
            offset,
            limits,
        } => {
            let mut moved = |v: f64, s: f64, o: f64| {
                let rounded = noise
                    .as_mut()
                    .map_or(0.0, |n| n.one((v * s).abs() + o.abs()));
                v * s + o + rounded
            };
            let values = x.iter().zip(scale).zip(offset);
            let mut out: Vec<f64> = values.map(|((v, s), o)| moved(*v, *s, *o)).collect();
            if let [low, high] = limits[..] {
                out.iter_mut().for_each(|v| *v = v.max(low).min(high));
                return Some(out);
            }
            out
        }
        Stage::Divide(rule) => rows::divide(rule, x, noise)?,
        Stage::Map(map) => rows::each(*map, x, noise)?,
        Stage::Local {
            starts,
            which,
            weights,
        } => filters::local(x, starts, which, weights, noise),
        Stage::Spline {
            first,
            values,
            factor,
        } => filters::spline(x, first, values, factor, noise),
        Stage::Median { indices, window } => {
            return Some(filters::median_filter(x, indices, *window))
        }
        Stage::Hampel {
            half,
            threshold,
            least,
        } => return Some(filters::hampel(x, *half, *threshold, *least, noise)),
        Stage::TopHat { half, smooth } => filters::top_hat(x, *half, *smooth, noise),
        Stage::Snip {
            half,
            decreasing,
            log,
        } => filters::snip(x, *half, *decreasing, *log, noise)?,
        Stage::Hull if p <= 2 => vec![0.0; p],
        Stage::Hull => filters::hull(x, noise),
        Stage::Sorted {
            weights,
            operator,
            terms,
            zero,
        } => corrections::sorted(x, weights, operator, terms, *zero, noise)?,
        Stage::Inverse {
            reference,
            unique,
            basis,
            operator,
            terms,
        } => corrections::inverse(x, [reference, unique, basis, operator, terms], noise)?,
        Stage::Bands {
            bands,
            measures,
            correct,
        } => corrections::bands(x, bands, measures, *correct, noise)?,
        Stage::Clipped {
            terms,
            rounds,
            tolerance,
        } => polynomials::clipped(x, *terms, *rounds, *tolerance, noise)?,
        Stage::Background {
            terms,
            rounds,
            high,
            positive,
            keep,
            spectrum,
        } => {
            let how = polynomials::Weighing {
                terms: *terms,
                rounds: *rounds,
                high: *high,
                positive: *positive,
                keep: *keep,
            };
            polynomials::background(x, how, spectrum, noise)?
        }
        Stage::Wavelet { low, .. } => filters::wavelet(x, low, shrinkage(stage), noise),
        Stage::Smooth { lambda, weights } => whittaker::smooth(x, *lambda, weights, noise)?,
        Stage::Baseline {
            lambda,
            rounds,
            rule,
        } => whittaker::baseline(x, *lambda, *rounds, *rule, noise)?,
        Stage::Linear { bias, gain, coef } => coef
            .chunks(p)
            .zip(gain.iter().zip(bias))
            .map(|(coef, (g, b))| total(x.iter().zip(coef).map(|(v, c)| v * c), noise) * g + b)
            .collect(),
        Stage::Kernel {
            spec,
            centers,
            coef,
            bias,
            gain,
            mean,
        } => {
            let alike = kernel::alike(x, spec, centers, noise);
            kernel::sums(&alike, coef, bias.len(), noise)
                .iter()
                .zip(bias.iter().zip(gain).zip(mean))
                .map(|(sum, ((b, g), m))| (sum + b) * g + m)
                .collect()
        }
        Stage::Votes(classes) => {
            let margins = Mat {
                rows: 1,
                cols: p,
                data: x.to_vec(),
            };
            crate::svm::svmda::vote(&margins, *classes).1.data
        }
    };
    if let Some(noise) = noise {
        out.iter_mut().for_each(|v| *v += noise.one(*v));
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}

/// `stages` on one row; `None` where one of them refuses it.
fn apply(stages: &[Stage], x: Vec<f64>, noise: &mut Option<Noise>) -> Option<Vec<f64>> {
    let mut same = true;
    stages
        .iter()
        .try_fold(x, |x, stage| apply_one(stage, &x, &mut same, noise))
}

impl Program {
    pub fn new(width: usize, stages: Vec<Stage>) -> Result<Program> {
        let own = |stage: &Stage| matches!(stage, Stage::Kernel { .. } | Stage::Votes(_));
        let program = Program::chained(width, stages)?;
        let stages = &program.stages;
        if model_of(stages).is_none_or(|at| stages[..at].iter().any(own)) {
            return Err(invalid("The last stages must be the model's."));
        }
        Ok(program)
    }

    /// The program of fitted preprocessing alone: its operation is `transform`
    /// and gives the row as the steps leave it (`exportPlan` of a Pipeline or
    /// a transformer without a model).
    pub fn of_steps(width: usize, stages: Vec<Stage>) -> Result<Program> {
        let own = |stage: &Stage| matches!(stage, Stage::Kernel { .. } | Stage::Votes(_));
        let mut program = Program::chained(width, stages)?;
        if program.stages.iter().any(own) {
            return Err(invalid("The steps hold a model."));
        }
        program.spectra = true;
        Ok(program)
    }

    fn chained(width: usize, stages: Vec<Stage>) -> Result<Program> {
        // The widths have to chain from the raw row to the outputs.
        let mut p = width;
        for (k, stage) in stages.iter().enumerate() {
            let fits = match stage {
                Stage::Snv => true,
                Stage::Select(c) | Stage::Zero(c) => c.iter().all(|&j| j < p),
                Stage::Scale { center, scale } => center.len() == p && scale.len() == p,
                Stage::Impute(fill) => fill.len() == p && k == 0,
                Stage::Window {
                    indices,
                    kernel,
                    edges,
                } => {
                    let w = kernel.len();
                    // (without padding: fewer outputs than inputs)
                    w > 0
                        && (indices.len() == p + w - 1
                            || indices.len() == p && w <= p && edges.is_empty())
                        && indices.iter().all(|&i| i <= p)
                        && edges.len().is_multiple_of(2 * w)
                        && (edges.is_empty() || p >= w)
                }
                Stage::Scatter {
                    weights,
                    reference,
                    basis,
                } => {
                    weights.len() == p
                        && basis.len().is_multiple_of(2 * p)
                        && *reference < basis.len() / (2 * p)
                }
                Stage::Project { weights, loadings } => {
                    !weights.is_empty()
                        && weights.len().is_multiple_of(p)
                        && loadings.len() == weights.len()
                }
                Stage::Filter {
                    mean,
                    weights,
                    loadings,
                    ..
                } => {
                    // (no component: a filter that found nothing to remove)
                    mean.len() == p
                        && weights.len().is_multiple_of(p)
                        && loadings.len() == weights.len()
                }
                Stage::MinMax {
                    scale,
                    offset,
                    limits,
                } => scale.len() == p && offset.len() == p && [0, 2].contains(&limits.len()),
                Stage::Local {
                    starts,
                    which,
                    weights,
                } => {
                    let reach = |(start, k): (&usize, &usize)| {
                        weights.get(*k).is_some_and(|w| start + w.len() <= p)
                    };
                    which.len() == starts.len() && starts.iter().zip(which).all(reach)
                }
                Stage::Spline {
                    first,
                    values,
                    factor,
                } => {
                    let size = values.len() / p;
                    let count = first.iter().max().map_or(0, |i| i + size);
                    first.len() == p
                        && size > 0
                        && values.len() == p * size
                        && !factor.is_empty()
                        && factor.len().is_multiple_of(count)
                }
                Stage::Median { indices, window } => {
                    window % 2 == 1
                        && indices.len() == p + window - 1
                        && indices.iter().all(|&i| i <= p)
                }
                Stage::Hampel { .. } | Stage::TopHat { .. } | Stage::Snip { .. } | Stage::Hull => {
                    true
                }
                Stage::Sorted {
                    weights,
                    operator,
                    terms,
                    ..
                } => {
                    weights.len() == p
                        && operator.len().is_multiple_of(p)
                        && terms.len() == operator.len()
                }
                Stage::Inverse {
                    reference,
                    unique,
                    basis,
                    operator,
                    terms,
                } => {
                    reference.len() == p
                        && unique.len() == p
                        && basis.len().is_multiple_of(p)
                        && operator.len().is_multiple_of(p)
                        && terms.len() == operator.len()
                }
                Stage::Bands {
                    bands, measures, ..
                } => {
                    let inside =
                        |b: &crate::preprocess::portable::BandPoint| b.low < p && b.high < p;
                    !bands.is_empty()
                        && !measures.is_empty()
                        && bands.iter().all(|b| b.len() > 2 && b.iter().all(inside))
                }
                Stage::Divide(Divisor::Level(offset)) => *offset >= 0.0,
                Stage::Divide(Divisor::Path(weights)) => weights.len() == p,
                Stage::Clipped { terms, rounds, .. } => *terms > 0 && p > *terms && *rounds > 0,
                Stage::Background {
                    terms,
                    rounds,
                    spectrum,
                    ..
                } => p > terms + 1 && *rounds > 0 && (spectrum.is_empty() || spectrum.len() == p),
                Stage::Wavelet { levels, low, .. } => {
                    p > 1 && *levels > 0 && low.len() > 1 && low.len().is_multiple_of(2)
                }
                Stage::Divide(Divisor::Norm(order)) => *order >= 1.0,
                Stage::Smooth { lambda, weights } => {
                    *lambda >= 0.0 && weights.len() == p && weights.iter().all(|w| *w >= 0.0)
                }
                Stage::Baseline { lambda, rounds, .. } => *lambda >= 0.0 && *rounds > 0,
                Stage::Divide(Divisor::Range { .. }) | Stage::Map(_) => true,
                Stage::Divide(Divisor::Interval {
                    columns, sample, ..
                }) => columns.len() > usize::from(*sample) && columns.iter().all(|&j| j < p),
                Stage::Divide(Divisor::Quotient { columns, reference }) => {
                    !columns.is_empty()
                        && columns.len() == reference.len()
                        && columns.iter().all(|&j| j < p)
                }
                Stage::Divide(Divisor::Tail {
                    percentile,
                    epsilon,
                }) => (0.0..=100.0).contains(percentile) && *epsilon >= 0.0,
                Stage::Divide(Divisor::Factor {
                    columns, weights, ..
                }) => {
                    !columns.is_empty()
                        && columns.len() == weights.len()
                        && columns.iter().all(|&j| j < p)
                }
                Stage::Linear { bias, gain, coef } => {
                    !bias.is_empty() && gain.len() == bias.len() && coef.len() == bias.len() * p
                }
                Stage::Kernel {
                    spec,
                    centers,
                    coef,
                    bias,
                    gain,
                    mean,
                } => {
                    !bias.is_empty()
                        && [gain, mean].iter().all(|v| v.len() == bias.len())
                        && centers.len().is_multiple_of(p)
                        && coef.len() == bias.len() * (centers.len() / p)
                        && spec.degree > 0
                }
                Stage::Votes(classes) => *classes > 1 && p == classes * (classes - 1) / 2,
            };
            if !fits || p == 0 {
                return Err(invalid(&format!("Stage {} does not fit its input.", k + 1)));
            }
            p = width_after(stage, p);
        }
        Ok(Program {
            width,
            stages,
            schema: None,
            scores: false,
            classes: None,
            spectra: false,
        })
    }

    /// The program of a PCA: its operation is `transform`.
    pub fn of_scores(mut self) -> Program {
        self.scores = true;
        self
    }

    /// The program of a classifier with these classes: its operation is
    /// `decision`, and `classify` gives the name of the largest value.
    pub fn of_classes(mut self, names: Vec<String>) -> Result<Program> {
        let distinct = |(k, name): (usize, &String)| !names[..k].contains(name);
        if !matches!(self.stages.last(), Some(Stage::Votes(count)) if *count == names.len())
            || !names.iter().enumerate().all(distinct)
        {
            return Err(invalid(
                "Class labels must be distinct when written as text, one for each output.",
            ));
        }
        self.classes = Some(names);
        Ok(self)
    }

    fn operation(&self) -> &'static str {
        if self.classes.is_some() {
            "decision"
        } else if self.scores || self.spectra {
            "transform"
        } else {
            "predict"
        }
    }

    /// Let the program check the axis of each row.
    pub fn align(&mut self, schema: Schema) -> Result<()> {
        if schema.axis.len() != self.width {
            return Err(invalid("The axis does not fit the rows."));
        }
        self.schema = Some(schema);
        Ok(())
    }

    /// Whether the pipeline starts with an imputer (NaN marks a gap).
    pub fn accepts_missing(&self) -> bool {
        matches!(self.stages.first(), Some(Stage::Impute(_)))
    }

    /// How many outputs a row has: one for each response, or for each variable
    /// that the steps leave.
    pub fn outputs(&self) -> usize {
        if self.spectra {
            return self
                .stages
                .iter()
                .fold(self.width, |p, s| width_after(s, p));
        }
        match self.stages.last() {
            Some(Stage::Linear { bias, .. } | Stage::Kernel { bias, .. }) => bias.len(),
            Some(Stage::Votes(classes)) => *classes,
            _ => 0,
        }
    }

    /// The exported program's own arithmetic on one row: its outputs; `None`
    /// where it refuses the row.
    pub fn run(&self, row: &[f64]) -> Option<Vec<f64>> {
        apply(&self.stages, self.accepted(row)?, &mut None)
    }

    /// The exported `assess`: the outputs of one row, and its T², Q and
    /// leverage.
    pub fn assess(&self, row: &[f64], d: &Domain) -> Option<(Vec<f64>, [f64; 3])> {
        let (prefix, model) = self.stages.split_at(self.stages.len() - 2);
        let x = apply(prefix, self.accepted(row)?, &mut None)?;
        let (p, a) = (x.len(), d.components);
        let mut residual: Vec<f64> = x
            .iter()
            .zip(&d.mean)
            .zip(&d.scale)
            .map(|((v, c), s)| (v - c) / s)
            .collect();
        let scores: Vec<f64> = (0..a)
            .map(|j| {
                let map = &d.projection[j * p..(j + 1) * p];
                sum(residual.iter().zip(map).map(|(v, w)| v * w))
            })
            .collect();
        for (j, score) in scores.iter().enumerate() {
            for (r, l) in residual.iter_mut().zip(&d.loadings[j * p..(j + 1) * p]) {
                *r -= score * l;
            }
        }
        let square = |v: f64| v * v;
        let t2 = sum(scores
            .iter()
            .zip(&d.score_scale)
            .map(|(t, s)| square(t / s)));
        let q = sum(residual.iter().zip(&d.scale).map(|(r, s)| square(r * s)));
        let h = 1.0 / d.rows as f64
            + sum((0..a).map(|j| {
                let map = &d.leverage_map[j * a..(j + 1) * a];
                let centred = scores.iter().zip(&d.center).map(|(t, c)| t - c);
                square(sum(centred.zip(map).map(|(t, w)| t * w)))
            }));
        let metrics = [t2, q, h];
        let out = apply(model, x, &mut None)?;
        metrics
            .iter()
            .all(|v| v.is_finite())
            .then_some((out, metrics))
    }

    fn accepted(&self, row: &[f64]) -> Option<Vec<f64>> {
        let gaps = self.accepts_missing();
        (row.len() == self.width && row.iter().all(|v| v.is_finite() || gaps && v.is_nan()))
            .then(|| row.to_vec())
    }

    /// Refuse a program that does not compute what the engine computes.
    ///
    /// `raw` holds the calibration rows unprocessed, `input` what the engine
    /// makes of them as model input, and `engine` its predictions, those of
    /// several responses row by row (of steps alone both are the preprocessed
    /// rows). The whole
    /// program runs on every row, `assess` included when there are limits.
    /// Every value has to agree within `abs_tol + rel_tol * largest`,
    /// `largest` being the largest value of its kind: the engine's own
    /// rounding is relative to that size, not to a prediction that happens
    /// to lie near zero.
    ///
    /// Rows that agree are not enough where rounding is amplified (columns
    /// collinear to rounding, a scaler on a variable that is constant to
    /// rounding, a small signal on a large baseline): the next row can
    /// differ. So the program also runs with random roundings in every
    /// stage. Both differences have to stay within a quarter of the
    /// tolerance for a prediction: a margin for the rows not tried.
    pub fn check(
        &self,
        raw: &Mat,
        input: &Mat,
        engine: &[f64],
        domain: Option<&Domain>,
        abs_tol: f64,
        rel_tol: f64,
    ) -> Result<()> {
        let outputs = self.outputs();
        let model = model_of(&self.stages).map(|at| &self.stages[at]);
        let seen = match model {
            _ if self.spectra => outputs,
            Some(Stage::Scale { center, .. }) => center.len(),
            _ => return Err(invalid("The last stages must be the model's.")),
        };
        let rows = engine.len() / outputs;
        if rows == 0
            || engine.len() != rows * outputs
            || (raw.rows, raw.cols) != (rows, self.width)
            || (input.rows, input.cols) != (rows, seen)
            || domain.is_some_and(|d| d.calibration.len() != rows)
        {
            return Err(invalid("The calibration rows do not fit the model."));
        }
        let tolerances: Vec<f64> = (0..outputs)
            .map(|k| {
                let own = engine.iter().skip(k).step_by(outputs);
                (abs_tol + rel_tol * largest(own.copied())) / 4.0
            })
            .collect();
        let metric = |k: usize| {
            domain.map_or(0.0, |d| {
                abs_tol + rel_tol * largest(d.calibration.iter().map(|m| m[k]))
            })
        };
        let metric_tolerance = [metric(0), metric(1), metric(2)];
        // At least 64 trials, so that the largest is near the extreme.
        let trials = 64usize.div_ceil(rows);
        let mut plain = Vec::with_capacity(rows);
        for i in 0..rows {
            let out = self.run(raw.row(i));
            let refused = out.is_none().then(|| self.refusal(raw.row(i))).flatten();
            if let Some((step, why)) = refused {
                return Err(Error::new(
                    "patworks:io:UnsupportedExport",
                    format!("The program would refuse calibration row {i} (0-based) at step {step}: {why}. Leave such rows out of the fit. Nothing was exported."),
                ));
            }
            plain.push(out);
        }
        let mut noise = Some(Noise(0x9e37_79b9_7f4a_7c15));
        for (i, expected) in engine.chunks(outputs).enumerate() {
            let refused = || vec![f64::NAN; outputs];
            let (own, metrics) = match domain {
                Some(d) => match self.assess(raw.row(i), d) {
                    Some((own, metrics)) => (own, Some((metrics, d.calibration[i]))),
                    None => (refused(), None),
                },
                None => (plain[i].take().unwrap_or_else(refused), None),
            };
            let mut roundings = vec![0.0f64; outputs];
            for _ in 0..trials {
                let moved = apply(&self.stages, raw.row(i).to_vec(), &mut noise);
                for (k, rounding) in roundings.iter_mut().enumerate() {
                    let by = |v: &Vec<f64>| (v[k] - own[k]).abs();
                    *rounding = rounding.max(moved.as_ref().map_or(f64::INFINITY, by));
                }
            }
            for (k, (&output, &expected)) in own.iter().zip(expected).enumerate() {
                let (rounding, tolerance) = (roundings[k], tolerances[k]);
                let error = (output - expected).abs();
                if error.is_nan() || error > tolerance || rounding.is_nan() || rounding > tolerance
                {
                    let (kind, value) = if self.spectra {
                        ("variable", "value")
                    } else if self.scores {
                        ("component", "score")
                    } else if self.classes.is_some() {
                        ("class", "decision value")
                    } else {
                        ("response", "prediction")
                    };
                    let which = if outputs == 1 {
                        String::new()
                    } else {
                        format!(" and {kind} {k} (0-based)")
                    };
                    // (rounding does not move it: the row itself is the cause)
                    if let Some(step) = self.emptied(raw.row(i)).filter(|_| rounding <= tolerance) {
                        return Err(Error::new(
                            "patworks:io:UnsupportedExport",
                            format!(
                                "Step {step} leaves nothing of calibration row {i} (0-based) but rounding: the row is flat, or it is only what the step subtracts. The program sets such a rest to 0 and the engine keeps it, so{which} the exported arithmetic gives {output} and the engine {expected}. Leave such rows out of the fit. Nothing was exported."
                            ),
                        ));
                    }
                    return Err(Error::new(
                        "patworks:io:UnsupportedExport",
                        format!(
                            "{} too ill-conditioned to export: on calibration row {i} (0-based){which} the exported arithmetic gives {output} and the engine {expected}, and rounding alone can move such a {value} by about {rounding:.1e} (at most {tolerance:.1e} is accepted). {} Nothing was exported.",
                            if self.spectra { "The steps are" } else { "The model is" },
                            self.cause(raw.row(i), input.row(i), k, tolerance)
                        ),
                    ));
                }
            }
            if let Some((own, engine)) = metrics {
                for k in 0..3 {
                    if (own[k] - engine[k]).abs() > metric_tolerance[k] {
                        let why = match self.emptied(raw.row(i)) {
                            Some(step) => format!("step {step} leaves nothing of the row but rounding, which the program sets to 0 and the engine keeps. Leave such rows out of the fit"),
                            None => "the score path is too ill-conditioned for domain checks. Fit fewer components".to_string(),
                        };
                        return Err(Error::new(
                            "patworks:io:ExportDomain",
                            format!(
                                "The exported arithmetic gives {} for the {} of calibration row {i} (0-based) and the engine {}: {why}, or export without calibration.",
                                own[k], VERIFICATION_COLUMNS[k], engine[k]
                            ),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    /// The step (1-based) that refuses a row which the engine takes, and why;
    /// `None` too where the reason is another one.
    fn refusal(&self, row: &[f64]) -> Option<(usize, &'static str)> {
        let mut x = self.accepted(row)?;
        let mut step = 0;
        for stage in &self.stages {
            step += usize::from(begins(stage));
            x = match apply_one(stage, &x, &mut false, &mut None) {
                Some(out) => out,
                None => {
                    let why = rows::reason(stage, &x);
                    return (!why.is_empty()).then_some((step, why));
                }
            };
        }
        None
    }

    /// The step (1-based) that subtracts a baseline and leaves of this row
    /// nothing but rounding, which the program sets to 0.
    fn emptied(&self, row: &[f64]) -> Option<usize> {
        let mut x = self.accepted(row)?;
        let mut step = 0;
        for stage in &self.stages {
            step += usize::from(begins(stage));
            let next = apply_one(stage, &x, &mut false, &mut None)?;
            let subtracts = matches!(
                stage,
                Stage::Project { .. }
                    | Stage::Baseline { .. }
                    | Stage::TopHat { .. }
                    | Stage::Snip { .. }
                    | Stage::Hull
                    | Stage::Clipped { .. }
                    | Stage::Background { .. }
            );
            if subtracts && largest(x.iter().copied()) > 0.0 && next.iter().all(|v| *v == 0.0) {
                return Some(step);
            }
            x = next;
        }
        None
    }

    /// Where the rounding that [`Program::check`] refused in the output
    /// `which` comes from, and what to do about it.
    fn cause(&self, raw: &[f64], input: &[f64], which: usize, tolerance: f64) -> String {
        // A divisor that is itself rounding: the program against itself with
        // noise, up to each scaling.
        let model = match model_of(&self.stages) {
            _ if self.spectra => self.stages.len(),
            Some(model) => model,
            None => return String::new(),
        };
        let mut noise = Some(Noise(0x2545_f491_4f6c_dd1d));
        let mut columns: Vec<usize> = (0..self.width).collect();
        let mut clean = raw.to_vec();
        let mut moved = vec![clean.clone(); 8];
        // The number of the step: a Zero stage belongs to the step before it.
        let mut step = 0;
        let mut same = true;
        let mut made = "";
        for (k, stage) in self.stages.iter().enumerate() {
            step += usize::from(begins(stage));
            if let Stage::Select(kept) = stage {
                // (none is left after a PCA)
                columns = kept
                    .iter()
                    .filter_map(|&j| columns.get(j))
                    .copied()
                    .collect();
            }
            if let Stage::Window {
                indices, kernel, ..
            } = stage
            {
                if indices.len() == clean.len() && !columns.is_empty() {
                    // (no padding: the outputs are those of whole windows)
                    let half = (kernel.len() - 1) / 2;
                    columns = columns[half..columns.len() - half].to_vec();
                }
            }
            let divisors = match stage {
                Stage::Scale { scale, .. } => scale.clone(),
                Stage::MinMax { scale, .. } => scale.iter().map(|s| 1.0 / s).collect(),
                _ => vec![],
            };
            if !divisors.is_empty() {
                let (mut worst, mut at) = (0.0, 0);
                for row in &moved {
                    for (j, (v, c)) in row.iter().zip(&clean).enumerate() {
                        let change = ((v - c) / divisors[j]).abs();
                        if change > worst {
                            (worst, at) = (change, j);
                        }
                    }
                }
                // In units of the fitted spread; an ordinary variable has 1e-10 or less.
                if worst > 1e-6 {
                    let place = if k == model {
                        "the scaling inside the model".to_string()
                    } else {
                        format!("step {step} (a scaler)")
                    };
                    let variable = match columns.get(at) {
                        Some(column) => {
                            format!("variable {column} (0-based column of the spectrum)")
                        }
                        None => format!("{made} {at} (0-based)"),
                    };
                    return format!(
                        "The cause is {variable}: after the steps before it, it is constant to rounding in the calibration rows, and {place} divides it by {:.1e}, which turns that rounding into a full-size variable. Remove the variable with a selector before the scaling, or avoid what makes it constant (a derivative where every spectrum is flat, for example).",
                        divisors[at]
                    );
                }
            }
            let next = apply_one(stage, &clean, &mut false, &mut None);
            let start = same;
            let rows: Option<Vec<_>> = moved
                .iter()
                .map(|row| {
                    same = start;
                    apply_one(stage, row, &mut same, &mut noise)
                })
                .collect();
            let (Some(next), Some(rows)) = (next, rows) else {
                return format!(
                    "Step {step} refuses this row once its values are rounded: the row is flat to rounding."
                );
            };
            if let Stage::Votes(classes) = stage {
                // The side of a machine's boundary, on which its vote depends.
                let pairs = (0..*classes).flat_map(|i| (i + 1..*classes).map(move |j| (i, j)));
                for (t, (first, second)) in pairs.enumerate() {
                    if moved.iter().any(|row| (row[t] >= 0.0) != (clean[t] >= 0.0)) {
                        return format!(
                            "This spectrum lies on the boundary between class {first} and class {second} (0-based, in the order of fitted.classes), so that rounding decides the vote of that machine: another program may choose the other class. Two classes with the same spectrum, or with nothing that tells them apart, do this. Leave the spectrum out of the fit."
                        );
                    }
                }
            }
            let differs = |by: f64| {
                let own = rows.iter().flat_map(|row| row.iter().zip(&next));
                let size = largest(clean.iter().copied());
                largest(own.map(|(v, c)| v - c)) > by * size
            };
            if matches!(stage, Stage::Clipped { .. }) && differs(1e-9) {
                return format!(
                    "Step {step} finds the polynomial under a spectrum in rounds, and this one lies, to rounding, on the limit of what counts as a peak or of the rule that ends the rounds. Leave the spectrum out of the fit, or change the tolerance a little."
                );
            }
            if matches!(
                stage,
                Stage::Hampel { .. } | Stage::Bands { .. } | Stage::Wavelet { .. }
            ) && differs(1e-12)
            {
                return format!(
                    "Step {step} decides value by value what it keeps, and here a value lies on the limit of its rule to rounding, which the steps before it decide. Put this step before those that compute new values."
                );
            }
            if matches!(
                stage,
                Stage::Smooth { .. } | Stage::Baseline { .. } | Stage::Spline { .. }
            ) {
                // The digits a solved curve loses, which no other stage does.
                let differences = rows
                    .iter()
                    .flat_map(|row| row.iter().zip(&next).map(|(v, c)| v - c));
                let size = largest(clean.iter().copied());
                if largest(differences) > 1e-12 * size {
                    return format!(
                        "Step {step} finds a smooth curve in what the steps before it computed: with a lambda of this size, or where the search for the curve stops just at its limit, their rounding moves it. Put this step before those that compute new values, or use a smaller lambda."
                    );
                }
            }
            (clean, moved) = (next, rows);
            if let Stage::Linear { .. } | Stage::Bands { .. } = stage {
                // (the scores of a PCA, or the features of bands)
                columns.clear();
                made = match stage {
                    Stage::Bands { .. } => "band feature",
                    _ => "PCA component",
                };
            }
        }
        let top = largest(raw.iter().copied().filter(|v| v.is_finite()));
        let fewer = if self.spectra {
            ""
        } else {
            ", or use fewer components"
        };
        let amplifies = format!(
            "The preprocessing amplifies rounding: the spectrum has values up to {top:.1e}, and what varies in it is small beside them, so too few digits remain. Subtract the constant baseline from the spectra before fitting{fewer}."
        );
        let Some(Stage::Scale { center, scale }) = self.stages.get(model) else {
            return amplifies;
        };
        // The outputs of the model that count: those of every machine for a vote.
        let machines = match self.stages.last() {
            Some(Stage::Votes(classes)) => 0..classes * (classes - 1) / 2,
            _ => which..which + 1,
        };
        // One rounding per kernel value or per preprocessed value, through the
        // coefficients.
        if let Stage::Kernel {
            spec,
            centers,
            coef,
            gain,
            ..
        } = &self.stages[model + 1]
        {
            let seen = input.iter().zip(center).zip(scale);
            let z: Vec<f64> = seen.map(|((v, c), s)| (v - c) / s).collect();
            let alike = kernel::alike(&z, spec, centers, &mut None);
            let of = |k: usize| {
                let own = coef[k * alike.len()..(k + 1) * alike.len()].iter();
                own.map(move |c| c * gain[k])
            };
            let size = |k: usize| {
                alike
                    .iter()
                    .zip(of(k))
                    .map(|(a, c)| (a * c).powi(2))
                    .sum::<f64>()
                    .sqrt()
            };
            let machine = machines
                .max_by(|a, b| size(*a).total_cmp(&size(*b)))
                .unwrap_or(0);
            if f64::EPSILON * size(machine) <= tolerance / 16.0 {
                return amplifies;
            }
            return format!(
                "The prediction is a small difference of large terms, one for each stored spectrum: their coefficients go up to {:.1e}. Use a smaller gamma (or boxConstraint), which keeps them small.",
                largest(of(machine))
            );
        }
        let Stage::Linear { gain, coef, .. } = &self.stages[model + 1] else {
            return amplifies;
        };
        let of = |k: usize| (gain[k], &coef[k * input.len()..(k + 1) * input.len()]);
        let size = |k: usize| {
            let (gain, coef) = of(k);
            input
                .iter()
                .zip(center)
                .zip(scale.iter().zip(coef))
                .map(|((v, c), (s, b))| (v.abs().max((v - c).abs()) / s * b * gain).powi(2))
                .sum::<f64>()
                .sqrt()
        };
        let machine = machines
            .max_by(|a, b| size(*a).total_cmp(&size(*b)))
            .unwrap_or(0);
        let (carried, (gain, coef)) = (size(machine), of(machine));
        if f64::EPSILON * carried > tolerance && self.scores {
            return format!(
                "Component {which} (0-based) hardly varies beside the size of the spectra (values up to {top:.1e} before the preprocessing), and whitening divides it by its standard deviation, {:.1e}. Use fewer components, or whiten: false.",
                1.0 / gain
            );
        }
        if f64::EPSILON * carried > tolerance {
            return format!(
                "The largest coefficient is {:.1e}: after the preprocessing the variables are collinear, or vary too little beside their size (values up to {top:.1e} before it). With MLR use fewer variables, or PLS or PCR; with PLS or PCR use fewer components; with a support vector machine a smaller gamma or boxConstraint; subtract a large constant baseline before fitting.",
                largest(coef.iter().zip(scale).map(|(b, s)| b / s * gain))
            );
        }
        amplifies
    }

    /// The standalone Python module (PATworks `emitPython`).
    pub fn python(&self, domain: Option<&Domain>) -> String {
        let has = |test: fn(&Stage) -> bool| self.stages.iter().any(test);
        let aligned = usize::from(self.schema.is_some());
        let mut out = python::HEAD
            .replace("@USE@", python::USE[aligned])
            .replace(
                "@NOTE@",
                if self.accepts_missing() {
                    python::IMPUTER_NOTE
                } else {
                    ""
                },
            )
            .replace("@WIDTH@", &self.width.to_string());
        let snv = has(|s| matches!(s, Stage::Snv));
        let scatter = has(|s| matches!(s, Stage::Scatter { .. }));
        let window = has(|s| matches!(s, Stage::Window { .. }));
        let divides = |test: fn(&Divisor) -> bool| {
            let own = |s: &Stage| matches!(s, Stage::Divide(rule) if test(rule));
            self.stages.iter().any(own)
        };
        let range = divides(|d| matches!(d, Divisor::Range { .. }));
        let interval = divides(|d| matches!(d, Divisor::Interval { .. }));
        let tail = divides(|d| matches!(d, Divisor::Tail { .. }));
        let smooth = has(|s| matches!(s, Stage::Smooth { .. }));
        let baseline = has(|s| matches!(s, Stage::Baseline { .. }));
        let spline = has(|s| matches!(s, Stage::Spline { .. }));
        if window || spline || snv || scatter || range || interval || tail {
            out += python::CONSTANT;
        }
        if snv || scatter || range || interval {
            out += python::FLAT;
        }
        if snv {
            out += python::SNV;
        }
        if window {
            out += python::WINDOW;
        }
        if scatter {
            out += python::SCATTER;
        }
        if has(|s| matches!(s, Stage::Project { .. })) {
            out += python::PROJECT;
        }
        if has(|s| matches!(s, Stage::Filter { .. })) {
            out += python::FILTER;
        }
        if has(|s| matches!(s, Stage::Local { .. })) {
            out += filters::LOCAL;
        }
        if spline {
            out += filters::SPLINE;
        }
        for (used, text) in [
            (
                has(|s| matches!(s, Stage::Inverse { .. })),
                corrections::INVERSE,
            ),
            (
                has(|s| matches!(s, Stage::Bands { .. })),
                corrections::BANDS,
            ),
        ] {
            if used {
                out += text;
            }
        }
        let median = has(|s| matches!(s, Stage::Median { .. }));
        let hampel = has(|s| matches!(s, Stage::Hampel { .. }));
        let top_hat = has(|s| matches!(s, Stage::TopHat { .. }));
        let snip = has(|s| matches!(s, Stage::Snip { .. }));
        let hull = has(|s| matches!(s, Stage::Hull));
        let wavelet = has(|s| matches!(s, Stage::Wavelet { .. }));
        let clipped = has(|s| matches!(s, Stage::Clipped { .. }));
        let background = has(|s| matches!(s, Stage::Background { .. }));
        for (used, text) in [
            (median || hampel || wavelet, filters::MEDIAN_OF),
            (median, filters::MEDIAN),
            (hampel, filters::HAMPEL),
            (top_hat || snip || hull || clipped, filters::ABOVE),
            (top_hat, filters::TOP_HAT),
            (snip, filters::SNIP),
            (hull, filters::HULL),
            (wavelet, filters::WAVELET),
            (clipped || background, polynomials::POLYNOMIALS),
            (clipped, polynomials::CLIPPED),
            (background, polynomials::BACKGROUND),
        ] {
            if used {
                out += text;
            }
        }
        if smooth || baseline {
            out += python::WHITTAKER;
        }
        if smooth {
            out += python::SMOOTH;
        }
        if baseline {
            out += python::BASELINE;
        }
        let sorted = has(|s| matches!(s, Stage::Sorted { .. }));
        if divides(|_| true) || sorted {
            out += python::DIVIDE;
        }
        if sorted {
            out += corrections::SORTED;
        }
        if has(|s| matches!(s, Stage::Kernel { .. })) {
            out += python::KERNEL;
        }
        if has(|s| matches!(s, Stage::Votes(_))) {
            out += python::VOTES;
        }
        for (used, text) in [
            (divides(|d| matches!(d, Divisor::Norm(_))), python::NORM),
            (range, python::RANGE),
            (
                divides(|d| matches!(d, Divisor::Factor { .. })),
                python::FACTOR,
            ),
            (interval, python::INTERVAL),
            (
                divides(|d| matches!(d, Divisor::Quotient { .. })),
                python::QUOTIENT,
            ),
            (tail, python::TAIL),
            (divides(|d| matches!(d, Divisor::Level(_))), python::LEVEL),
            (divides(|d| matches!(d, Divisor::Path(_))), python::PATH),
        ] {
            if used {
                out += text;
            }
        }
        out.push('\n');
        // The lines of each stage; the model's two after the split.
        let mut run = Vec::with_capacity(self.stages.len());
        let mut width = self.width;
        for (k, stage) in self.stages.iter().enumerate() {
            let tag = format!("_S{}", k + 1);
            let mut constant =
                |name: &str, values: String| out += &format!("{tag}_{name} = {values}\n");
            run.push(match stage {
                Stage::Snv => "    x = _snv(x)\n".to_string(),
                Stage::Select(columns) => {
                    constant("KEEP", whole_list(columns));
                    format!("    x = [x[i] for i in {tag}_KEEP]\n")
                }
                Stage::Zero(columns) => {
                    constant("ZERO", whole_list(columns));
                    format!("    for i in {tag}_ZERO:\n        x[i] = 0.0\n")
                }
                Stage::Scale { center, scale } => {
                    constant("OFFSET", list(center));
                    constant("SCALE", list(scale));
                    format!("    x = _checked([(v-c)/s for v,c,s in zip(x,{tag}_OFFSET,{tag}_SCALE)])\n")
                }
                Stage::Impute(fill) => {
                    constant("FILL", list(fill));
                    format!("    x = _checked([s if math.isnan(v) else v for v,s in zip(x,{tag}_FILL)])\n")
                }
                Stage::Window {
                    indices,
                    kernel,
                    edges,
                } => {
                    constant("A", whole_list(indices));
                    constant("B", list(kernel));
                    constant("C", list(edges));
                    format!("    x = _window(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Scatter {
                    weights,
                    reference,
                    basis,
                } => {
                    constant("A", list(weights));
                    constant("B", reference.to_string());
                    constant("C", list(basis));
                    format!("    x = _scatter(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Project { weights, loadings } => {
                    constant("A", list(weights));
                    constant("B", list(loadings));
                    format!("    x = _project(x, {tag}_A, {tag}_B)\n")
                }
                Stage::Filter {
                    mean,
                    weights,
                    loadings,
                    sequential,
                    restore,
                } => {
                    constant("A", list(mean));
                    constant("B", list(weights));
                    constant("C", list(loadings));
                    let (sequential, restore) = (truth(*sequential), truth(*restore));
                    format!("    x = _filter(x, {tag}_A, {tag}_B, {tag}_C, {sequential}, {restore})\n")
                }
                Stage::MinMax {
                    scale,
                    offset,
                    limits,
                } => {
                    constant("SCALE", list(scale));
                    constant("OFFSET", list(offset));
                    let mut line = format!("    x = _checked([v*s+o for v,s,o in zip(x,{tag}_SCALE,{tag}_OFFSET)])\n");
                    if let [low, high] = limits[..] {
                        line += &format!("    x = [min({high:?}, max({low:?}, v)) for v in x]\n");
                    }
                    line
                }
                Stage::Divide(Divisor::Norm(order)) => format!("    x = _norm(x, {order:?})\n"),
                Stage::Divide(Divisor::Range { from_min }) => {
                    format!("    x = _range(x, {})\n", truth(*from_min))
                }
                Stage::Divide(Divisor::Factor {
                    columns,
                    weights,
                    span,
                }) => {
                    constant("A", whole_list(columns));
                    constant("B", list(weights));
                    format!("    x = _factor(x, {tag}_A, {tag}_B, {span:?})\n")
                }
                Stage::Divide(Divisor::Interval {
                    columns,
                    sample,
                    zero,
                }) => {
                    constant("A", whole_list(columns));
                    let (sample, zero) = (truth(*sample), truth(*zero));
                    format!("    x = _interval(x, {tag}_A, {sample}, {zero})\n")
                }
                Stage::Divide(Divisor::Quotient { columns, reference }) => {
                    constant("A", whole_list(columns));
                    constant("B", list(reference));
                    format!("    x = _quotient(x, {tag}_A, {tag}_B)\n")
                }
                Stage::Divide(Divisor::Tail {
                    percentile,
                    epsilon,
                }) => format!("    x = _tail(x, {percentile:?}, {epsilon:?})\n"),
                Stage::Divide(Divisor::Level(offset)) => {
                    format!("    x = _level(x, {offset:?})\n")
                }
                Stage::Divide(Divisor::Path(weights)) => {
                    constant("A", list(weights));
                    format!("    x = _path(x, {tag}_A)\n")
                }
                Stage::Sorted {
                    weights,
                    operator,
                    terms,
                    zero,
                } => {
                    constant("A", list(weights));
                    constant("B", list(operator));
                    constant("C", list(terms));
                    let zero = truth(*zero);
                    format!("    x = _sorted(x, {tag}_A, {tag}_B, {tag}_C, {zero})\n")
                }
                Stage::Inverse {
                    reference,
                    unique,
                    basis,
                    operator,
                    terms,
                } => {
                    for (name, values) in ["A", "B", "C", "D", "E"]
                        .iter()
                        .zip([reference, unique, basis, operator, terms])
                    {
                        constant(name, list(values));
                    }
                    format!("    x = _inverse(x, {tag}_A, {tag}_B, {tag}_C, {tag}_D, {tag}_E)\n")
                }
                Stage::Bands {
                    bands,
                    measures,
                    correct,
                } => {
                    let point = |b: &crate::preprocess::portable::BandPoint| {
                        format!("({:?}, {}, {}, {:?})", b.at, b.low, b.high, b.part)
                    };
                    let band = |b: &Vec<_>| {
                        let points: Vec<String> = b.iter().map(point).collect();
                        format!("[{}]", points.join(", "))
                    };
                    let each: Vec<String> = bands.iter().map(band).collect();
                    constant("A", format!("[\n    {},\n]", each.join(",\n    ")));
                    let names: Vec<String> =
                        measures.iter().map(|m| format!("'{}'", m.name())).collect();
                    let (names, correct) = (names.join(", "), truth(*correct));
                    format!("    x = _bands(x, {tag}_A, [{names}], {correct})\n")
                }
                Stage::Clipped {
                    terms,
                    rounds,
                    tolerance,
                } => format!("    x = _clipped(x, {terms}, {rounds}, {tolerance:?})\n"),
                Stage::Background {
                    terms,
                    rounds,
                    high,
                    positive,
                    keep,
                    spectrum,
                } => {
                    constant("A", list(spectrum));
                    let (positive, keep) = (truth(*positive), truth(*keep));
                    format!("    x = _background(x, {terms}, {rounds}, {high:?}, {positive}, {keep}, {tag}_A)\n")
                }
                Stage::Wavelet {
                    low,
                    mirror,
                    each,
                    soft,
                    fixed,
                    ..
                } => {
                    let limits = filters::wavelet_limits(width, shrinkage(stage));
                    constant("A", list(low));
                    constant("B", rows_of(limits.iter().map(|l| &l[..])));
                    let [mirror, each, soft, fixed] = [mirror, each, soft, fixed].map(|f| truth(*f));
                    format!("    x = _wavelet(x, {tag}_A, {tag}_B, {mirror}, {each}, {soft}, {fixed})\n")
                }
                Stage::Map(map) => python::map(*map).to_string(),
                Stage::Local {
                    starts,
                    which,
                    weights,
                } => {
                    constant("A", whole_list(starts));
                    constant("B", whole_list(which));
                    constant("C", rows_of(weights.iter().map(|w| &w[..])));
                    format!("    x = _local(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Spline {
                    first,
                    values,
                    factor,
                } => {
                    let size = values.len() / first.len();
                    let count = first.iter().max().map_or(0, |i| i + size);
                    constant("A", whole_list(first));
                    constant("B", rows_of(values.chunks(size)));
                    constant("C", rows_of(factor.chunks(factor.len() / count)));
                    format!("    x = _spline(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Median { indices, window } => {
                    constant("A", whole_list(indices));
                    format!("    x = _median_filter(x, {tag}_A, {window})\n")
                }
                Stage::Hampel {
                    half,
                    threshold,
                    least,
                } => format!("    x = _hampel(x, {half}, {threshold:?}, {least:?})\n"),
                Stage::TopHat { half, smooth } => {
                    format!("    x = _top_hat(x, {half}, {})\n", truth(*smooth))
                }
                Stage::Snip {
                    half,
                    decreasing,
                    log,
                } => {
                    let (decreasing, log) = (truth(*decreasing), truth(*log));
                    format!("    x = _snip(x, {half}, {decreasing}, {log})\n")
                }
                Stage::Hull => "    x = _hull(x)\n".to_string(),
                Stage::Smooth { lambda, weights } => {
                    constant("A", list(weights));
                    format!("    x = _smooth(x, {lambda:?}, {tag}_A)\n")
                }
                Stage::Baseline {
                    lambda,
                    rounds,
                    rule,
                } => {
                    let (rule, option) = match rule {
                        Reweighting::AsLS { asymmetry } => ("AsLS", *asymmetry),
                        Reweighting::AirPLS => ("AirPLS", 0.0),
                        Reweighting::ArPLS { tolerance } => ("ArPLS", *tolerance),
                    };
                    format!("    x = _baseline(x, {lambda:?}, {rounds}, '{rule}', {option:?})\n")
                }
                Stage::Linear { bias, gain, coef } => {
                    let each: Vec<String> =
                        coef.chunks(coef.len() / bias.len()).map(list).collect();
                    constant("COEF", format!("[\n    {},\n]", each.join(",\n    ")));
                    constant("GAIN", list(gain));
                    constant("BIAS", list(bias));
                    format!(
                        "    x = _checked([math.fsum(v*w for v,w in zip(x,col))*g+b\n                  for col,g,b in zip({tag}_COEF,{tag}_GAIN,{tag}_BIAS)])\n"
                    )
                }
                Stage::Kernel {
                    spec,
                    centers,
                    coef,
                    bias,
                    gain,
                    mean,
                } => {
                    let each = (0..bias.len()).map(|k| {
                        let m = coef.len() / bias.len();
                        list(&coef[k * m..(k + 1) * m])
                    });
                    let each: Vec<String> = each.collect();
                    constant("CENTERS", list(centers));
                    constant("COEF", format!("[\n    {},\n]", each.join(",\n    ")));
                    constant("BIAS", list(bias));
                    constant("GAIN", list(gain));
                    constant("MEAN", list(mean));
                    let (kind, scale) = (spec.kind.name(), spec.scale);
                    let (degree, offset) = (spec.degree, spec.offset);
                    format!(
                        "    x = _checked([(v+b)*g+m for v,b,g,m in zip(\n        _kernel(x, '{kind}', {scale:?}, {degree}, {offset:?}, {tag}_CENTERS, {tag}_COEF),\n        {tag}_BIAS, {tag}_GAIN, {tag}_MEAN)])\n"
                    )
                }
                Stage::Votes(classes) => format!("    x = _votes(x, {classes})\n"),
            });
            width = width_after(stage, width);
        }
        let operation = self.operation();
        let outer = [operation, "_ordered"][aligned];
        let mut entry = outer;
        if domain.is_some() {
            let last = run.split_off(run.len() - 2);
            // The exact prefix once, for the output and the diagnostics.
            out += &python::FINISH.replace("@OUTER@", outer);
            out += &last.concat();
            out += "    return x\n";
            entry = "_prepare";
        }
        out += &python::ENTRY.replace("@ENTRY@", entry);
        out += if self.accepts_missing() {
            python::IMPUTER_GUARD
        } else {
            python::GUARD
        };
        out += &run.concat();
        out += "    return x\n";
        match &self.schema {
            Some(schema) => out += &schema.python().replace("@OPERATION@", operation),
            None => out += &python::MANY.replace("@OPERATION@", operation),
        }
        if let Some(classes) = &self.classes {
            let names: Vec<String> = classes.iter().map(|c| format!("'{}'", digits(c))).collect();
            out += &python::CLASSES
                .replace("@NAMES@", &names.join(", "))
                .replace("@ARGS@", ["", ", metadata"][aligned]);
        }
        if let Some(d) = domain {
            let ([t2, q, h], rules) = (d.limits, d.limit_method.rules());
            out += &format!(
                "\n# Limits at confidence {:?}: T2 {t2:?} ({}), Q {q:?} ({}), leverage {h:?} ({}).\nLIMIT_METHOD = '{}'\nCONFIDENCE = {:?}\n",
                d.confidence, rules[0], rules[1], rules[2], d.limit_method.name(), d.confidence
            );
            for (name, values) in [
                ("Mean", &d.mean[..]),
                ("Scale", &d.scale),
                ("Projection", &d.projection),
                ("Loadings", &d.loadings),
                ("ScoreScale", &d.score_scale),
                ("Center", &d.center),
                ("LeverageMap", &d.leverage_map),
                ("Limits", &d.limits),
            ] {
                out += &format!("_D{name} = {}\n", list(values));
            }
            let row = ["row", "_align(row, _feature_order(metadata))"][aligned];
            out += &python::ASSESS
                .replace("@N@", &d.rows.to_string())
                .replace("@ARGS@", ["", ", metadata"][aligned])
                .replace("@ROW@", row);
        }
        out
    }
}

/// The shortest text that reads back to the same double, always a Python
/// float literal ("1.0", "-0.0", "1e-7").
fn list(values: &[f64]) -> String {
    let items: Vec<String> = values.iter().map(|v| format!("{v:?}")).collect();
    format!("[{}]", items.join(", "))
}

/// A list of lists of numbers, one on each line.
fn rows_of<'a>(rows: impl Iterator<Item = &'a [f64]>) -> String {
    let each: Vec<String> = rows.map(list).collect();
    format!("[\n    {},\n]", each.join(",\n    "))
}

/// A text of the user's as the hexadecimal digits of its UTF-8 bytes: data,
/// never code.
fn digits(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

fn truth(value: bool) -> &'static str {
    if value {
        "True"
    } else {
        "False"
    }
}

fn whole_list(values: &[usize]) -> String {
    let items: Vec<String> = values.iter().map(usize::to_string).collect();
    format!("[{}]", items.join(", "))
}

// ------------------------------------------------------------------ verifier

/// The error text of every nonfinite refusal of the generated source.
pub const NONFINITE: &str = "Nonfinite input or intermediate result";

impl Program {
    /// A bundle's `verify.py` (PATworks `bundleVerifier`): `reference_rows`
    /// check rows, those a wrong header or an infinite value makes it refuse,
    /// the limit rule of `domain`, and the tolerances, which live here and not
    /// in the manifest.
    pub fn verifier(
        &self,
        domain: Option<&Domain>,
        reference_rows: usize,
        abs_tol: f64,
        rel_tol: f64,
    ) -> Result<String> {
        if ![abs_tol, rel_tol]
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0)
        {
            return Err(Error::new(
                "patworks:io:ExportTolerance",
                "AbsTol and RelTol must be finite and nonnegative.",
            ));
        }
        let gaps = self.accepts_missing();
        let aligned = usize::from(self.schema.is_some());
        let mut others = "lambda: model.@OPERATION@_many([row]@META@)".to_string();
        let mut extra = "";
        let mut outputs = self.outputs();
        let mut checks = String::new();
        if let Some(d) = domain {
            // The source must carry the limit rule it was exported with.
            checks = format!(
                "    if model.LIMIT_METHOD != '{}' or model.CONFIDENCE != {:?}:\n        raise ValueError(\"Limit rule differs from the exported one\")\n",
                d.limit_method.name(),
                d.confidence
            );
            others += ", lambda: model.assess(row@META@)";
            outputs += VERIFICATION_COLUMNS.len();
            extra = r#"            d = model.assess(row@META@)
            if actual != d["output"]:
                raise ValueError("assessment output differs from direct operation")
            actual = actual + [d[k] for k in ("t2", "q", "leverage", "t2_limit", "q_limit",
                "leverage_limit", "t2_flag", "q_flag", "leverage_flag", "outside_domain")]
"#;
        }
        if let Some(classes) = &self.classes {
            // The names, too, are those it was exported with.
            let names: Vec<String> = classes.iter().map(|c| format!("'{}'", digits(c))).collect();
            checks = format!(
                "    if model.CLASS_NAMES != tuple(bytes.fromhex(s).decode('utf-8') for s in [{}]):\n        raise ValueError(\"Class names differ from the exported ones\")\n",
                names.join(", ")
            );
            others += ", lambda: model.classify(row@META@)";
            extra = r#"            scores = values[P:]
            if scores and model.classify(row@META@) != model.CLASS_NAMES[max(range(Q), key=scores.__getitem__)]:
                raise ValueError("the class differs from WebAssembly's")
"#;
        }
        let mut cases = vec![("reference.tsv", reference_rows, "")];
        for (file, rejection) in self.schema.iter().flat_map(Schema::header_checks) {
            cases.push((file, 1, rejection));
        }
        if gaps {
            cases.push(("nonfinite.tsv", 3, NONFINITE));
        }
        for (file, rows, rejection) in cases {
            checks += &format!("    verify(\"{file}\", {rows}, \"{rejection}\")\n");
        }
        Ok(python::VERIFY
            .replace("@P@", &self.width.to_string())
            .replace("@Q@", &outputs.to_string())
            .replace("@ABS@", &format!("{abs_tol:?}"))
            .replace("@REL@", &format!("{rel_tol:?}"))
            .replace("@GAPS@", if gaps { "True" } else { "False" })
            .replace("@HEADER@", python::HEADER[aligned])
            .replace("@EXTRA@", extra)
            .replace("@OTHERS@", &others)
            .replace("@META@", ["", ", metadata"][aligned])
            .replace("@OPERATION@", self.operation())
            .replace("@CHECKS@", &checks))
    }
}

#[cfg(test)]
mod tests;

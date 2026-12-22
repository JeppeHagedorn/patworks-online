//! Regression metrics. Ports of `patworks.metrics.evaluate` (the metrics
//! `rmse`, `mse`, `mae`, `r2`, `sep`, `slope`, `syx`, `rpd` and `rpdsep`,
//! with `SampleWeights`; the classification metrics are in
//! [`crate::class_metrics`]), `patworks.metrics.definition` and
//! `patworks.metrics.rpd` (`evaluate` of "rpd" or "rpdsep").
//!
//! Every value comes from the moments of [`crate::agreement`] (PATworks'
//! `agreementMoments`) under the conventions of `regressionMetric.m`, so no
//! metric depends on the units (no overflow or underflow of squares) or on a
//! large common offset. [`rmse`], [`r2`] and [`bias`] are the plain
//! one-response forms that the cross-validation and the page use.
//!
//! Conventions (PATworks'): the error is prediction minus reference; SEP is
//! the sample standard deviation of the errors (divides by n - 1, or with
//! weights uses the effective sample size `1/sum(w_i^2)` of the normalised
//! weights); the slope is of the predictions regressed on the reference
//! (`yp = a + b*y`, not the reverse); Syx is the standard deviation of the
//! points about that line (divides by n - 2); RPD is the sample SD of the
//! references over the RMSE of the same rows (SD/RMSE), and `rpdsep` over the
//! SEP (SD/SEP, bias removed). With several responses the
//! value is the plain mean of the per-response values (RMSE is not the root
//! of a pooled MSE). See [`crate::regression_statistics`] for the table form
//! with missing values, cohorts and batches, whose R² differs for a constant
//! reference (NaN there, 1 or 0 here).

use crate::agreement::{moments, Moments, Parts};
use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Root mean squared error, `sqrt(mean((y - prediction)^2))`.
pub fn rmse(y: &[f64], prediction: &[f64]) -> f64 {
    moments(y, prediction, None, Parts::ERRORS).rms
}

/// Coefficient of determination, `1 - SS_res / SS_tot` about the mean of `y`.
///
/// Special cases follow `patworks.metrics.evaluate`: fewer than two samples
/// give NaN; a constant `y` gives 1 when every prediction is exact and 0
/// otherwise (instead of 0/0 or -Inf). This is not the squared correlation:
/// predictions `[2, 3, 4]` of `[1, 2, 3]` correlate perfectly and score -0.5.
pub fn r2(y: &[f64], prediction: &[f64]) -> f64 {
    value_of(Metric::R2, &moments(y, prediction, None, Parts::REFERENCE))
}

/// Mean of `prediction - y`.
pub fn bias(y: &[f64], prediction: &[f64]) -> f64 {
    moments(y, prediction, None, Parts::ERRORS).bias
}

// ------------------------------------------------------------------ definition

/// The built-in metrics of `patworks.metrics.definition`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Metric {
    Mse,
    Rmse,
    Mae,
    R2,
    /// Reference SD / RMSE.
    Rpd,
    /// Reference SD / SEP.
    RpdSep,
    Sep,
    Syx,
    Slope,
    Accuracy,
    BalancedAccuracy,
    Mcc,
}

/// What `definition(NAME)` returns: the canonical spelling, the task
/// (`"regression"` or `"classification"`) and the direction (`"minimize"`,
/// `"maximize"`, or `"none"` for the slope, whose target is 1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Definition {
    pub metric: Metric,
    pub name: &'static str,
    pub task: &'static str,
    pub direction: &'static str,
}

const DEFINITIONS: [(Metric, &str, &str, &str); 12] = [
    (Metric::Mse, "mse", "regression", "minimize"),
    (Metric::Rmse, "rmse", "regression", "minimize"),
    (Metric::Mae, "mae", "regression", "minimize"),
    (Metric::R2, "r2", "regression", "maximize"),
    (Metric::Rpd, "rpd", "regression", "maximize"),
    (Metric::RpdSep, "rpdsep", "regression", "maximize"),
    (Metric::Sep, "sep", "regression", "minimize"),
    (Metric::Syx, "syx", "regression", "minimize"),
    (Metric::Slope, "slope", "regression", "none"),
    (Metric::Accuracy, "accuracy", "classification", "maximize"),
    (
        Metric::BalancedAccuracy,
        "balancedAccuracy",
        "classification",
        "maximize",
    ),
    (Metric::Mcc, "mcc", "classification", "maximize"),
];

/// Port of `patworks.metrics.definition`: any case, with `-`, `_` and
/// spaces ignored; `matthewsCorrelation`, `matthewsCorrCoef` and `matthews`
/// mean `mcc`; the set-specific labels `rpdc`, `rpdcv` and `rpdp` mean `rpd`
/// (they name the rows, they do not choose them). Other names are
/// `patworks:metrics:UnknownMetric`.
pub fn definition(name: &str) -> Result<Definition> {
    let mut requested: String = name
        .chars()
        .filter(|c| !matches!(c, '-' | '_' | ' '))
        .collect::<String>()
        .to_ascii_lowercase();
    if matches!(
        requested.as_str(),
        "matthewscorrelation" | "matthewscorrcoef" | "matthews"
    ) {
        requested = "mcc".into();
    }
    if matches!(requested.as_str(), "rpdc" | "rpdcv" | "rpdp") {
        requested = "rpd".into();
    }
    DEFINITIONS
        .iter()
        .find(|(_, canonical, _, _)| canonical.eq_ignore_ascii_case(&requested))
        .map(|&(metric, name, task, direction)| Definition {
            metric,
            name,
            task,
            direction,
        })
        .ok_or_else(|| {
            Error::new(
                "patworks:metrics:UnknownMetric",
                "Metric must be mse, rmse, mae, r2, rpd, rpdsep, sep, syx, slope, accuracy, balancedAccuracy or mcc.",
            )
        })
}

// ------------------------------------------------------------------ evaluate

/// What `[value, details] = evaluate(...)` returns for a regression metric.
#[derive(Clone, Debug, PartialEq)]
pub struct Evaluation {
    pub definition: Definition,
    /// Mean of `per_output`.
    pub value: f64,
    /// One value per response (column).
    pub per_output: Vec<f64>,
    pub sample_count: usize,
    /// Samples with a positive weight (all of them without weights).
    pub positive_weight_count: usize,
    /// Sum of the weights (the sample count without weights).
    pub total_weight: f64,
    /// The two terms of each ratio, for `rpd` and `rpdsep`.
    pub ratio: Option<RatioTerms>,
}

/// The details `evaluate` adds for `rpd` and `rpdsep`: the terms of each
/// response's ratio, from the same moments.
#[derive(Clone, Debug, PartialEq)]
pub struct RatioTerms {
    /// The name as requested, in capitals without separators (`"RPDCV"`).
    pub label: String,
    /// `"rmse"` or `"sep"`.
    pub denominator: &'static str,
    pub reference_sd: Vec<f64>,
    pub prediction_error: Vec<f64>,
}

/// Every regression metric of one response at once, plus the bias.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RegressionScores {
    pub mse: f64,
    pub rmse: f64,
    pub mae: f64,
    pub r2: f64,
    pub sep: f64,
    pub slope: f64,
    pub syx: f64,
    /// Intercept of the line of `slope` (NaN where the slope is). Not one of
    /// `evaluate`'s metrics.
    pub intercept: f64,
    /// Mean error, prediction minus reference (weighted with weights). Not
    /// one of `evaluate`'s metrics; it is the mean that `sep` subtracts.
    pub bias: f64,
    /// Reference SD / RMSE and reference SD / SEP.
    pub rpd: f64,
    pub rpd_sep: f64,
    /// Sample SD of the references (divisor n - 1, weighted as SEP).
    pub reference_sd: f64,
    pub sample_count: usize,
    pub positive_weight_count: usize,
    pub total_weight: f64,
}

/// Validated weights: the rows of positive weight and the total.
struct Weights<'a> {
    all: &'a [f64],
    active: usize,
    total: f64,
}

/// `+metrics/+internal/weights.m`.
fn check_weights(weights: &[f64], count: usize) -> Result<Weights<'_>> {
    if weights.len() != count || weights.iter().any(|w| !w.is_finite() || *w < 0.0) {
        return Err(Error::new(
            "patworks:metrics:InvalidWeights",
            "SampleWeights must contain one finite nonnegative numeric weight per sample.",
        ));
    }
    let total: f64 = weights.iter().sum();
    if !total.is_finite() || total <= 0.0 {
        return Err(Error::new(
            "patworks:metrics:InvalidWeights",
            "SampleWeights must have a finite positive sum.",
        ));
    }
    Ok(Weights {
        all: weights,
        active: weights.iter().filter(|w| **w > 0.0).count(),
        total,
    })
}

fn invalid_responses() -> Error {
    Error::new(
        "patworks:metrics:InvalidResponses",
        "Regression responses and predictions must be finite real numeric matrices.",
    )
}

fn prediction_size() -> Error {
    Error::new(
        "patworks:metrics:PredictionSize",
        "Responses and predictions must have identical sample/response sizes.",
    )
}

/// `+metrics/+internal/regressionInputs.m` for matrices.
fn check_inputs(truth: &Mat, prediction: &Mat) -> Result<()> {
    if truth.data.is_empty()
        || prediction.data.is_empty()
        || !truth.is_finite()
        || !prediction.is_finite()
    {
        return Err(invalid_responses());
    }
    if truth.rows != prediction.rows || truth.cols != prediction.cols {
        return Err(prediction_size());
    }
    Ok(())
}

/// Euclidean norm without overflow or underflow of the squares (the scaled
/// sum of squares of the reference BLAS `dnrm2`), as MATLAB's `vecnorm`.
pub fn norm2(x: impl IntoIterator<Item = f64>) -> f64 {
    let mut scale = 0.0f64;
    let mut ssq = 1.0f64;
    for v in x {
        if v != 0.0 {
            let a = v.abs();
            if scale < a {
                ssq = 1.0 + ssq * (scale / a) * (scale / a);
                scale = a;
            } else {
                ssq += (a / scale) * (a / scale);
            }
        }
    }
    scale * ssq.sqrt()
}

/// The moments `regressionMetric.m` asks for.
fn parts_of(metric: Metric) -> Parts {
    match metric {
        Metric::R2 | Metric::Rpd => Parts::REFERENCE,
        Metric::Sep => Parts::SPREAD,
        Metric::RpdSep => Parts {
            spread: true,
            ..Parts::REFERENCE
        },
        Metric::Slope | Metric::Syx => Parts {
            line: true,
            ..Parts::ERRORS
        },
        _ => Parts::ERRORS,
    }
}

/// `regressionMetric.m`: the metric from the moments, with the conventions
/// for constant references and small samples.
fn value_of(metric: Metric, m: &Moments) -> f64 {
    let (n, n_eff) = (m.count, m.effective_count);
    let when = |defined: bool, value: f64| if defined { value } else { f64::NAN };
    match metric {
        Metric::Mse => m.mse,
        Metric::Rmse => m.rms,
        Metric::Mae => m.mae,
        // A constant reference: 1 for perfect predictions, else 0.
        Metric::R2 if m.constant => when(n > 1, f64::from(u8::from(m.all_exact))),
        Metric::R2 => when(n > 1, m.r2),
        Metric::Sep => when(n >= 2 && n_eff > 1.0, m.error_sd),
        Metric::Slope => when(n >= 2 && !m.constant, m.slope),
        Metric::Syx => when(
            n >= 3 && n_eff > 2.0 && !m.constant && m.slope.is_finite(),
            m.line_sd,
        ),
        Metric::Rpd => when(n >= 2 && n_eff > 1.0, m.rpd),
        Metric::RpdSep => when(n >= 2 && n_eff > 1.0, m.rpd_sep),
        Metric::Accuracy | Metric::BalancedAccuracy | Metric::Mcc => f64::NAN,
    }
}

/// Port of `patworks.metrics.evaluate` for the regression metrics: `truth`
/// and `prediction` have samples in rows and responses in columns, finite;
/// `sample_weights` (one nonnegative weight per sample, positive sum)
/// switches to the weighted formulas, where rows of weight 0 take no part.
/// Classification names score numeric class labels (one per sample, a row
/// or column vector) with [`crate::class_metrics::evaluate_classes`].
pub fn evaluate(
    truth: &Mat,
    prediction: &Mat,
    metric: &str,
    sample_weights: Option<&[f64]>,
) -> Result<Evaluation> {
    let definition = definition(metric)?;
    if definition.task != "regression" {
        // Class labels are always one per sample (VectorAsSamples aside).
        let labels = |m: &Mat| crate::class_metrics::Labels::Numeric(m.data.clone());
        if truth.rows.min(truth.cols) > 1 || prediction.rows.min(prediction.cols) > 1 {
            return Err(Error::new(
                "patworks:metrics:InvalidLabels",
                "Class labels must be nonempty vectors.",
            ));
        }
        let e = crate::class_metrics::evaluate_classes(
            &labels(truth),
            &labels(prediction),
            metric,
            sample_weights,
            None,
        )?;
        return Ok(Evaluation {
            definition,
            value: e.value,
            per_output: vec![e.value],
            sample_count: e.sample_count,
            positive_weight_count: e.positive_weight_count,
            total_weight: e.total_weight,
            ratio: None,
        });
    }
    check_inputs(truth, prediction)?;
    let n = truth.rows;
    let weights = sample_weights.map(|w| check_weights(w, n)).transpose()?;
    let kind = definition.metric;
    let measured: Vec<Moments> = (0..truth.cols)
        .map(|j| {
            moments(
                &truth.column(j),
                &prediction.column(j),
                weights.as_ref().map(|w| w.all),
                parts_of(kind),
            )
        })
        .collect();
    let per_output: Vec<f64> = measured.iter().map(|m| value_of(kind, m)).collect();
    let value = per_output.iter().sum::<f64>() / per_output.len() as f64;
    let ratio = matches!(kind, Metric::Rpd | Metric::RpdSep).then(|| {
        let sep = kind == Metric::RpdSep;
        RatioTerms {
            label: metric
                .chars()
                .filter(|c| !matches!(c, '-' | '_' | ' '))
                .collect::<String>()
                .to_ascii_uppercase(),
            denominator: if sep { "sep" } else { "rmse" },
            reference_sd: measured.iter().map(|m| m.reference_sd).collect(),
            prediction_error: measured
                .iter()
                .map(|m| match (m.count > 1, sep) {
                    (false, _) => f64::NAN,
                    (true, true) => m.error_sd,
                    (true, false) => m.rms,
                })
                .collect(),
        }
    });
    Ok(Evaluation {
        definition,
        value,
        per_output,
        sample_count: n,
        positive_weight_count: weights.as_ref().map_or(n, |w| w.active),
        total_weight: weights.as_ref().map_or(n as f64, |w| w.total),
        ratio,
    })
}

/// Every regression metric of `evaluate` for one response, with the same
/// checks and formulas, plus the (weighted) mean error.
pub fn regression_scores(
    truth: &[f64],
    prediction: &[f64],
    sample_weights: Option<&[f64]>,
) -> Result<RegressionScores> {
    let finite = |x: &[f64]| !x.is_empty() && x.iter().all(|v| v.is_finite());
    if !finite(truth) || !finite(prediction) {
        return Err(invalid_responses());
    }
    if truth.len() != prediction.len() {
        return Err(prediction_size());
    }
    scores(truth, prediction, sample_weights)
}

/// [`regression_scores`] without weights and without the finiteness check:
/// the same formulas, so a NaN or infinite value gives NaN or infinite
/// metrics instead of `patworks:metrics:InvalidResponses` (what the
/// JavaScript `evaluate` reported before it gained these metrics).
pub fn regression_scores_unchecked(truth: &[f64], prediction: &[f64]) -> Result<RegressionScores> {
    if truth.is_empty() || truth.len() != prediction.len() {
        return Err(Error::new(
            "patworks:metrics:PredictionSize",
            "Responses and predictions must have identical, non-zero sizes.",
        ));
    }
    scores(truth, prediction, None)
}

fn scores(
    truth: &[f64],
    prediction: &[f64],
    sample_weights: Option<&[f64]>,
) -> Result<RegressionScores> {
    let n = truth.len();
    let weights = sample_weights.map(|w| check_weights(w, n)).transpose()?;
    let m = moments(
        truth,
        prediction,
        weights.as_ref().map(|w| w.all),
        Parts::ALL,
    );
    let get = |metric| value_of(metric, &m);
    let slope = get(Metric::Slope);
    Ok(RegressionScores {
        mse: get(Metric::Mse),
        rmse: get(Metric::Rmse),
        mae: get(Metric::Mae),
        r2: get(Metric::R2),
        sep: get(Metric::Sep),
        slope,
        intercept: if slope.is_nan() { slope } else { m.intercept },
        syx: get(Metric::Syx),
        bias: m.bias,
        rpd: get(Metric::Rpd),
        rpd_sep: get(Metric::RpdSep),
        reference_sd: m.reference_sd,
        sample_count: n,
        positive_weight_count: weights.as_ref().map_or(n, |w| w.active),
        total_weight: weights.as_ref().map_or(n as f64, |w| w.total),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    fn value(metric: &str, t: &[f64], p: &[f64], w: Option<&[f64]>) -> f64 {
        evaluate(&col(t), &col(p), metric, w).unwrap().value
    }

    #[test]
    fn known_values() {
        let y = [1.0, 2.0, 3.0, 4.0];
        let p = [1.5, 2.0, 2.5, 5.0];
        assert!((rmse(&y, &p) - (1.5f64 / 4.0).sqrt()).abs() < 1e-15);
        assert!((r2(&y, &p) - (1.0 - 1.5 / 5.0)).abs() < 1e-15);
        assert!((bias(&y, &p) - 0.25).abs() < 1e-15);
        assert_eq!(r2(&y, &y), 1.0);
    }

    #[test]
    fn r2_special_cases_match_patworks() {
        // Handoff Appendix A1.3: perfect correlation, R^2 = -0.5.
        let y = [1.0, 2.0, 3.0];
        let p = [2.0, 3.0, 4.0];
        assert_eq!(bias(&y, &p), 1.0);
        assert_eq!(rmse(&y, &p), 1.0);
        assert!((r2(&y, &p) + 0.5).abs() < 1e-15);
        // Constant truth: exact predictions score 1, anything else 0.
        assert_eq!(r2(&[2.0, 2.0, 2.0], &[2.0, 2.0, 2.0]), 1.0);
        assert_eq!(r2(&[2.0, 2.0, 2.0], &[2.0, 2.5, 2.0]), 0.0);
        // Fewer than two samples: undefined.
        assert!(r2(&[1.0], &[1.0]).is_nan());
        assert!(r2(&[], &[]).is_nan());
    }

    #[test]
    fn definitions_follow_definition_m() {
        let d = definition("BALANCED-accuracy").unwrap();
        assert_eq!(
            (d.name, d.task, d.direction),
            ("balancedAccuracy", "classification", "maximize")
        );
        assert_eq!(definition("RMSE").unwrap().direction, "minimize");
        assert_eq!(definition("slope").unwrap().direction, "none");
        assert_eq!(definition("Matthews_Correlation").unwrap().name, "mcc");
        assert_eq!(
            definition("notAMetric").unwrap_err().id,
            "patworks:metrics:UnknownMetric"
        );
        let e = evaluate(&col(&[1.0, 2.0]), &col(&[1.0, 1.0]), "accuracy", None).unwrap();
        assert_eq!((e.value, e.per_output), (0.5, vec![0.5]));
    }

    #[test]
    fn rmse_does_not_overflow() {
        // MetricsTest.rmseAvoidsOverflowOfIntermediateSquaredErrors
        let v = value("rmse", &[0.0, 0.0], &[1e200, 1e200], None);
        assert!((v / 1e200 - 1.0).abs() < 5e-15);
        // MetricsTest.zeroWeightRowsCannotOverflowAnOtherwiseFiniteMetric
        let w = [1.0, 0.0, 1.0];
        assert_eq!(
            value(
                "mse",
                &[0.0, -f64::MAX, 0.0],
                &[0.0, f64::MAX, 0.0],
                Some(&w)
            ),
            0.0
        );
    }

    #[test]
    fn checks_inputs_and_weights() {
        let ok = col(&[1.0, 2.0, 3.0]);
        for bad in [
            vec![1.0, -1.0, 1.0],
            vec![0.0; 3],
            vec![1.0, 2.0],
            vec![1.0, f64::INFINITY, 1.0],
        ] {
            let e = evaluate(&ok, &ok, "rmse", Some(&bad)).unwrap_err();
            assert_eq!(e.id, "patworks:metrics:InvalidWeights");
        }
        let e = evaluate(&col(&[1.0, f64::NAN]), &col(&[1.0, 2.0]), "rmse", None).unwrap_err();
        assert_eq!(e.id, "patworks:metrics:InvalidResponses");
        let wide = Mat::new(3, 2, vec![1.0; 6]).unwrap();
        let e = evaluate(&wide, &ok, "mae", None).unwrap_err();
        assert_eq!(e.id, "patworks:metrics:PredictionSize");
    }

    #[test]
    fn unchecked_scores_propagate_missing_values() {
        let s = regression_scores_unchecked(&[1.0, f64::NAN, 3.0], &[1.0, 2.0, 3.5]).unwrap();
        for v in [s.mse, s.rmse, s.mae, s.r2, s.sep, s.slope, s.syx, s.bias] {
            assert!(v.is_nan());
        }
        let finite = regression_scores_unchecked(&[1.0, 2.0, 3.0], &[1.0, 2.5, 3.5]).unwrap();
        assert_eq!(
            finite,
            regression_scores(&[1.0, 2.0, 3.0], &[1.0, 2.5, 3.5], None).unwrap()
        );
    }

    #[test]
    fn scores_equal_evaluate() {
        let t = [1.0, 3.0, 2.0, 5.0, 4.0];
        let p = [1.2, 2.5, 2.6, 4.1, 4.4];
        let w = [1.0, 2.0, 0.0, 1.5, 0.5];
        for weights in [None, Some(&w[..])] {
            let s = regression_scores(&t, &p, weights).unwrap();
            let got = [s.mse, s.rmse, s.mae, s.r2, s.sep, s.slope, s.syx];
            for (name, v) in ["mse", "rmse", "mae", "r2", "sep", "slope", "syx"]
                .iter()
                .zip(got)
            {
                assert_eq!(v, value(name, &t, &p, weights), "{name}");
            }
        }
    }
}

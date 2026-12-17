//! Regression metrics. Ports of `patworks.metrics.evaluate` (the metrics
//! `rmse`, `mse`, `mae`, `r2`, `sep`, `slope` and `syx`, with
//! `SampleWeights`; the classification metrics are in
//! [`crate::class_metrics`]) and `patworks.metrics.definition`.
//!
//! [`rmse`], [`r2`] and [`bias`] are the plain one-response forms that the
//! cross-validation and the page use. [`evaluate`] and [`regression_scores`]
//! follow `evaluate.m` line by line, sample weights included.
//!
//! Conventions (PATworks'): the error is prediction minus reference; SEP is
//! the sample standard deviation of the errors (divides by n - 1, or with
//! weights uses the effective sample size `1/sum(w_i^2)` of the normalised
//! weights); the slope is of the predictions regressed on the reference
//! (`yp = a + b*y`, not the reverse); Syx is the standard deviation of the
//! points about that line (divides by n - 2). With several responses the
//! value is the plain mean of the per-response values (RMSE is not the root
//! of a pooled MSE). See [`crate::regression_statistics`] for the table form
//! with missing values, cohorts and batches, whose R² differs for a constant
//! reference (NaN there, 1 or 0 here).

use crate::error::{Error, Result};
use crate::matrix::Mat;

/// Root mean squared error, `sqrt(mean((y - prediction)^2))`.
pub fn rmse(y: &[f64], prediction: &[f64]) -> f64 {
    let n = y.len() as f64;
    (y.iter()
        .zip(prediction)
        .map(|(a, b)| (a - b) * (a - b))
        .sum::<f64>()
        / n)
        .sqrt()
}

/// Coefficient of determination, `1 - SS_res / SS_tot` about the mean of `y`.
///
/// Special cases follow `patworks.metrics.evaluate`: fewer than two samples
/// give NaN; a constant `y` gives 1 when every prediction is exact and 0
/// otherwise (instead of 0/0 or -Inf). This is not the squared correlation:
/// predictions `[2, 3, 4]` of `[1, 2, 3]` correlate perfectly and score -0.5.
pub fn r2(y: &[f64], prediction: &[f64]) -> f64 {
    if y.len() < 2 {
        return f64::NAN;
    }
    let n = y.len() as f64;
    let mean = y.iter().sum::<f64>() / n;
    let residual: f64 = y
        .iter()
        .zip(prediction)
        .map(|(a, b)| (a - b) * (a - b))
        .sum();
    if y.iter().all(|v| *v == y[0]) {
        return if residual == 0.0 { 1.0 } else { 0.0 };
    }
    let total: f64 = y.iter().map(|a| (a - mean) * (a - mean)).sum();
    1.0 - residual / total
}

/// Mean of `prediction - y`.
pub fn bias(y: &[f64], prediction: &[f64]) -> f64 {
    y.iter().zip(prediction).map(|(a, b)| b - a).sum::<f64>() / y.len() as f64
}

// ------------------------------------------------------------------ definition

/// The built-in metrics of `patworks.metrics.definition`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Metric {
    Mse,
    Rmse,
    Mae,
    R2,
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

const DEFINITIONS: [(Metric, &str, &str, &str); 10] = [
    (Metric::Mse, "mse", "regression", "minimize"),
    (Metric::Rmse, "rmse", "regression", "minimize"),
    (Metric::Mae, "mae", "regression", "minimize"),
    (Metric::R2, "r2", "regression", "maximize"),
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
/// mean `mcc`. Other names are `patworks:metrics:UnknownMetric`.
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
                "Metric must be mse, rmse, mae, r2, sep, syx, slope, accuracy, balancedAccuracy or mcc.",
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
    /// Mean error, prediction minus reference (weighted with weights). Not
    /// one of `evaluate`'s metrics; it is the mean that `sep` subtracts.
    pub bias: f64,
    pub sample_count: usize,
    pub positive_weight_count: usize,
    pub total_weight: f64,
}

/// Validated weights: the active rows and their weights divided by the total.
struct Weights {
    active: Vec<usize>,
    normalized: Vec<f64>,
    total: f64,
}

/// `+metrics/+internal/weights.m`.
fn check_weights(weights: &[f64], count: usize) -> Result<Weights> {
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
    let active: Vec<usize> = (0..count).filter(|&i| weights[i] > 0.0).collect();
    let normalized = active.iter().map(|&i| weights[i] / total).collect();
    Ok(Weights {
        active,
        normalized,
        total,
    })
}

/// `+metrics/+internal/regressionInputs.m` for matrices.
fn check_inputs(truth: &Mat, prediction: &Mat) -> Result<()> {
    if truth.data.is_empty()
        || prediction.data.is_empty()
        || !truth.is_finite()
        || !prediction.is_finite()
    {
        return Err(Error::new(
            "patworks:metrics:InvalidResponses",
            "Regression responses and predictions must be finite real numeric matrices.",
        ));
    }
    if truth.rows != prediction.rows || truth.cols != prediction.cols {
        return Err(Error::new(
            "patworks:metrics:PredictionSize",
            "Responses and predictions must have identical sample/response sizes.",
        ));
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

/// Left-to-right sum.
fn sum(x: impl IntoIterator<Item = f64>) -> f64 {
    x.into_iter().fold(0.0, |s, v| s + v)
}

/// MATLAB `std(x, 0)`: about `sum(x)/n`, divided by n - 1.
fn sample_std(x: &[f64]) -> f64 {
    let n = x.len() as f64;
    let mean = sum(x.iter().copied()) / n;
    (sum(x.iter().map(|v| (v - mean) * (v - mean))) / (n - 1.0)).sqrt()
}

fn is_constant(t: &[f64]) -> bool {
    t.iter().all(|v| *v == t[0])
}

/// One response without weights: `evaluate.m`, the `isempty(SampleWeights)` branch.
fn unweighted(metric: Metric, t: &[f64], p: &[f64]) -> f64 {
    let n = t.len();
    let inv_n = 1.0 / n as f64;
    let r: Vec<f64> = p.iter().zip(t).map(|(p, t)| p - t).collect();
    let slope = || {
        let mu_y = sum(t.iter().copied()) * inv_n;
        let mu_p = sum(p.iter().copied()) * inv_n;
        let num = sum(t.iter().zip(p).map(|(t, p)| (t - mu_y) * (p - mu_p)));
        let den = sum(t.iter().map(|t| (t - mu_y) * (t - mu_y)));
        let b = if is_constant(t) { f64::NAN } else { num / den };
        (b, mu_y, mu_p)
    };
    match metric {
        Metric::Mse => sum(r.iter().map(|e| e * e)) * inv_n,
        Metric::Rmse => norm2(r.iter().copied()) * inv_n.sqrt(),
        Metric::Mae => sum(r.iter().map(|e| e.abs())) * inv_n,
        Metric::R2 => {
            if n < 2 {
                return f64::NAN;
            }
            let numerator = sum(r.iter().map(|e| e * e));
            let center = sum(t.iter().copied()) * inv_n;
            let denominator = sum(t.iter().map(|t| (t - center) * (t - center)));
            constant_r2(t, numerator).unwrap_or(1.0 - numerator / denominator)
        }
        Metric::Sep if n >= 2 => sample_std(&r),
        Metric::Slope if n >= 2 => slope().0,
        Metric::Syx if n >= 3 => {
            let (b, mu_y, mu_p) = slope();
            if !b.is_finite() {
                return f64::NAN;
            }
            norm2(t.iter().zip(p).map(|(t, p)| (p - mu_p) - b * (t - mu_y)))
                / ((n - 2) as f64).sqrt()
        }
        _ => f64::NAN,
    }
}

/// R² of a constant reference: 1 for exact predictions, 0 otherwise.
fn constant_r2(t: &[f64], numerator: f64) -> Option<f64> {
    is_constant(t).then_some(if numerator == 0.0 { 1.0 } else { 0.0 })
}

/// One response with weights: `evaluate.m`, the weighted branch, on the
/// rows with a positive weight (`t`, `p`) and their normalised weights `w`.
fn weighted(metric: Metric, t: &[f64], p: &[f64], w: &[f64]) -> f64 {
    let pos = t.len();
    let r: Vec<f64> = p.iter().zip(t).map(|(p, t)| p - t).collect();
    let n_eff = 1.0 / sum(w.iter().map(|w| w * w));
    let wsum = |f: &dyn Fn(usize) -> f64| sum((0..pos).map(|i| w[i] * f(i)));
    let slope = || {
        let mu_y = wsum(&|i| t[i]);
        let mu_p = wsum(&|i| p[i]);
        let num = wsum(&|i| (t[i] - mu_y) * (p[i] - mu_p));
        let den = wsum(&|i| (t[i] - mu_y) * (t[i] - mu_y));
        let b = if is_constant(t) { f64::NAN } else { num / den };
        (b, mu_y, mu_p)
    };
    match metric {
        Metric::Mse => wsum(&|i| r[i] * r[i]),
        Metric::Rmse => norm2((0..pos).map(|i| w[i].sqrt() * r[i])),
        Metric::Mae => wsum(&|i| r[i].abs()),
        Metric::R2 if pos > 1 => {
            let numerator = wsum(&|i| r[i] * r[i]);
            let center = wsum(&|i| t[i]);
            let denominator = wsum(&|i| (t[i] - center) * (t[i] - center));
            constant_r2(t, numerator).unwrap_or(1.0 - numerator / denominator)
        }
        Metric::Sep if pos >= 2 && n_eff > 1.0 => {
            let bias = wsum(&|i| r[i]);
            ((n_eff / (n_eff - 1.0)) * wsum(&|i| (r[i] - bias) * (r[i] - bias))).sqrt()
        }
        Metric::Slope if pos >= 2 => slope().0,
        Metric::Syx if pos >= 3 && n_eff > 2.0 => {
            let (b, mu_y, mu_p) = slope();
            if !b.is_finite() {
                return f64::NAN;
            }
            let fit = |i: usize| (p[i] - mu_p) - b * (t[i] - mu_y);
            ((n_eff / (n_eff - 2.0)) * wsum(&|i| fit(i) * fit(i))).sqrt()
        }
        _ => f64::NAN,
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
        });
    }
    check_inputs(truth, prediction)?;
    let n = truth.rows;
    let weights = sample_weights.map(|w| check_weights(w, n)).transpose()?;
    let per_output: Vec<f64> = (0..truth.cols)
        .map(|j| column(definition.metric, truth, prediction, j, weights.as_ref()))
        .collect();
    let value = per_output.iter().sum::<f64>() / per_output.len() as f64;
    Ok(Evaluation {
        definition,
        value,
        per_output,
        sample_count: n,
        positive_weight_count: weights.as_ref().map_or(n, |w| w.active.len()),
        total_weight: weights.as_ref().map_or(n as f64, |w| w.total),
    })
}

fn column(
    metric: Metric,
    truth: &Mat,
    prediction: &Mat,
    j: usize,
    weights: Option<&Weights>,
) -> f64 {
    match weights {
        None => unweighted(metric, &truth.column(j), &prediction.column(j)),
        Some(w) => {
            let t: Vec<f64> = w.active.iter().map(|&i| truth.get(i, j)).collect();
            let p: Vec<f64> = w.active.iter().map(|&i| prediction.get(i, j)).collect();
            weighted(metric, &t, &p, &w.normalized)
        }
    }
}

/// Every regression metric of `evaluate` for one response, with the same
/// checks and formulas, plus the (weighted) mean error.
pub fn regression_scores(
    truth: &[f64],
    prediction: &[f64],
    sample_weights: Option<&[f64]>,
) -> Result<RegressionScores> {
    let t = Mat::new(truth.len(), 1, truth.to_vec())?;
    let p = Mat::new(prediction.len(), 1, prediction.to_vec())?;
    check_inputs(&t, &p)?;
    scores(&t, &p, sample_weights)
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
    let t = Mat::new(truth.len(), 1, truth.to_vec())?;
    let p = Mat::new(prediction.len(), 1, prediction.to_vec())?;
    scores(&t, &p, None)
}

fn scores(t: &Mat, p: &Mat, sample_weights: Option<&[f64]>) -> Result<RegressionScores> {
    let (truth, prediction) = (&t.data, &p.data);
    let n = truth.len();
    let weights = sample_weights.map(|w| check_weights(w, n)).transpose()?;
    let get = |metric| column(metric, t, p, 0, weights.as_ref());
    let bias = match &weights {
        None => sum((0..n).map(|i| prediction[i] - truth[i])) / n as f64,
        Some(w) => sum(w
            .active
            .iter()
            .zip(&w.normalized)
            .map(|(&i, w)| w * (prediction[i] - truth[i]))),
    };
    Ok(RegressionScores {
        mse: get(Metric::Mse),
        rmse: get(Metric::Rmse),
        mae: get(Metric::Mae),
        r2: get(Metric::R2),
        sep: get(Metric::Sep),
        slope: get(Metric::Slope),
        syx: get(Metric::Syx),
        bias,
        sample_count: n,
        positive_weight_count: weights.as_ref().map_or(n, |w| w.active.len()),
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

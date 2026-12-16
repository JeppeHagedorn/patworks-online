//! Regression metrics. Ports of `patworks.metrics.rmse` and `r2`.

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

#[cfg(test)]
mod tests {
    use super::*;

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
}

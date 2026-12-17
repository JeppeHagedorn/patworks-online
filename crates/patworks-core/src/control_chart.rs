//! EWMA and two-sided tabular CUSUM charts of prediction residuals. Port of
//! `patworks.monitoring.ResidualControlChart`.
//!
//! `fit` learns each response's target (the reference mean, or a fixed
//! value) and sample SD from a stable reference period and starts the chart;
//! `update` charts new residuals in acquisition order and carries the state
//! on, so one call over all rows equals calls over consecutive chunks, or one
//! row at a time. A missing residual (NaN) pauses its response; an alarm does
//! not reset the chart. Row numbers are 0-based (PATworks' `Row` is 1-based).
//!
//! On the standardised scale `z = (r - target) / sd`:
//! `S = (1 - lambda) S + lambda z`, its variance
//! `V = (1 - lambda)^2 V + lambda^2` (the exact start-up variance), the EWMA
//! alarm `|S| > L sqrt(V)`; `C+ = max(0, C+ + z - k)`,
//! `C- = min(0, C- + z + k)`, the CUSUM alarm `C+ > h` or `C- < -h`
//! (Montgomery, Introduction to Statistical Quality Control, ch. 9).

use crate::error::{Error, Result};
use crate::matrix::Mat;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ChartOptions {
    /// EWMA weight of the newest residual, in (0, 1] (0.2).
    pub lambda: f64,
    /// EWMA limit half-width in SDs of the EWMA (3).
    pub limit_multiplier: f64,
    /// CUSUM reference value k, in reference SDs (0.5).
    pub allowance: f64,
    /// CUSUM decision limit h, in reference SDs (5).
    pub decision_interval: f64,
}

impl Default for ChartOptions {
    fn default() -> Self {
        ChartOptions {
            lambda: 0.2,
            limit_multiplier: 3.0,
            allowance: 0.5,
            decision_interval: 5.0,
        }
    }
}

impl ChartOptions {
    /// The constructor's validators, in their order.
    pub fn check(&self) -> Result<()> {
        let bad = |id: &'static str, text: &str| Err(Error::new(id, text.to_string()));
        if self.lambda.is_nan() || self.lambda <= 0.0 {
            return bad(
                "MATLAB:validators:mustBePositive",
                "Lambda must be positive.",
            );
        }
        if self.lambda > 1.0 {
            return bad(
                "MATLAB:validators:mustBeLessThanOrEqual",
                "Lambda must be at most 1.",
            );
        }
        if self.limit_multiplier.is_nan() || self.limit_multiplier <= 0.0 {
            return bad(
                "MATLAB:validators:mustBePositive",
                "LimitMultiplier must be positive.",
            );
        }
        if !self.limit_multiplier.is_finite() {
            return bad(
                "MATLAB:validators:mustBeFinite",
                "LimitMultiplier must be finite.",
            );
        }
        if self.allowance.is_nan() || self.allowance < 0.0 {
            return bad(
                "MATLAB:validators:mustBeNonnegative",
                "Allowance must be nonnegative.",
            );
        }
        if !self.allowance.is_finite() {
            return bad(
                "MATLAB:validators:mustBeFinite",
                "Allowance must be finite.",
            );
        }
        if self.decision_interval.is_nan() || self.decision_interval <= 0.0 {
            return bad(
                "MATLAB:validators:mustBePositive",
                "DecisionInterval must be positive.",
            );
        }
        if !self.decision_interval.is_finite() {
            return bad(
                "MATLAB:validators:mustBeFinite",
                "DecisionInterval must be finite.",
            );
        }
        Ok(())
    }
}

/// A fitted chart and its state after the rows charted so far.
#[derive(Clone, Debug, PartialEq)]
pub struct ResidualControlChart {
    pub options: ChartOptions,
    pub target: Vec<f64>,
    /// Sample SD of the reference residuals.
    pub reference_scale: Vec<f64>,
    /// Non-missing reference residuals per response.
    pub calibration_count: Vec<usize>,
    /// Residuals charted so far per response.
    pub valid_count: Vec<usize>,
    pub rows_seen: usize,
    smoothed: Vec<f64>,
    ewma_variance: Vec<f64>,
    positive_sum: Vec<f64>,
    negative_sum: Vec<f64>,
}

/// The chart values of `update`, rows x responses, row-major. Entries of a
/// missing residual are NaN (alarms false).
#[derive(Clone, Debug, PartialEq)]
pub struct ChartUpdate {
    pub rows: usize,
    pub responses: usize,
    /// 0-based row number of each check since `fit`.
    pub row: Vec<usize>,
    pub residual: Vec<f64>,
    pub available: Vec<bool>,
    pub ewma: Vec<f64>,
    pub lower_limit: Vec<f64>,
    pub upper_limit: Vec<f64>,
    pub cusum_positive: Vec<f64>,
    pub cusum_negative: Vec<f64>,
    pub ewma_alarm: Vec<bool>,
    pub cusum_alarm: Vec<bool>,
    /// Residuals charted per response up to and including each row.
    pub valid_count: Vec<usize>,
}

fn check_residuals(values: &Mat) -> Result<()> {
    if values.rows == 0 || values.cols == 0 {
        return Err(Error::new(
            "MATLAB:validators:mustBeNonempty",
            "Residuals must not be empty.",
        ));
    }
    if values.data.iter().any(|v| v.is_infinite()) {
        return Err(Error::new(
            "patworks:monitoring:Residuals",
            "Supply a dense matrix of finite residuals or NaNs.",
        ));
    }
    Ok(())
}

impl ResidualControlChart {
    /// Learn the targets and SDs from the reference residuals (NaN =
    /// missing) and start the chart. `target`: `None` for the reference
    /// means, one value for every response, or one per response.
    pub fn fit(options: ChartOptions, residuals: &Mat, target: Option<&[f64]>) -> Result<Self> {
        options.check()?;
        check_residuals(residuals)?;
        if let Some(t) = target {
            if t.iter().any(|v| !v.is_finite()) {
                return Err(Error::new(
                    "MATLAB:validators:mustBeFinite",
                    "Target must be finite.",
                ));
            }
        }
        let (n, p) = (residuals.rows, residuals.cols);
        let mut count = vec![0usize; p];
        let mut mean = vec![0.0; p];
        let mut scale = vec![0.0; p];
        let mut problem = false;
        for j in 0..p {
            let values: Vec<f64> = (0..n)
                .map(|i| residuals.data[i * p + j])
                .filter(|v| !v.is_nan())
                .collect();
            count[j] = values.len();
            let c = values.len() as f64;
            mean[j] = values.iter().sum::<f64>() / c;
            scale[j] = if values.len() == 1 {
                0.0
            } else {
                (values.iter().map(|v| (v - mean[j]).powi(2)).sum::<f64>() / (c - 1.0)).sqrt()
            };
            let lo = values.iter().cloned().fold(f64::INFINITY, f64::min);
            let hi = values.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let constant = !values.is_empty() && lo == hi;
            if values.len() < 2
                || constant
                || scale[j].is_nan()
                || scale[j] <= 0.0
                || !scale[j].is_finite()
            {
                problem = true;
            }
        }
        if problem {
            return Err(Error::new(
                "patworks:monitoring:ReferenceScale",
                "Each response needs two or more finite reference residuals with positive sample SD.",
            ));
        }
        let target = match target {
            None => mean,
            Some([t]) => vec![*t; p],
            Some(t) if t.len() == p => t.to_vec(),
            Some(_) => {
                return Err(Error::new(
                    "patworks:monitoring:ChartTarget",
                    "Supply a scalar or one target per response.",
                ))
            }
        };
        Ok(ResidualControlChart {
            options,
            target,
            reference_scale: scale,
            calibration_count: count,
            valid_count: vec![0; p],
            rows_seen: 0,
            smoothed: vec![0.0; p],
            ewma_variance: vec![0.0; p],
            positive_sum: vec![0.0; p],
            negative_sum: vec![0.0; p],
        })
    }

    pub fn responses(&self) -> usize {
        self.target.len()
    }

    /// Chart the rows of `residuals` (rows x responses, NaN = missing) and
    /// keep the state after the last row.
    pub fn update(&mut self, residuals: &Mat) -> Result<ChartUpdate> {
        check_residuals(residuals)?;
        let (n, p) = (residuals.rows, residuals.cols);
        if p != self.responses() {
            return Err(Error::new(
                "patworks:monitoring:ChartWidth",
                "Supply one column per fitted response in its original order.",
            ));
        }
        let nan = vec![f64::NAN; n * p];
        let mut out = ChartUpdate {
            rows: n,
            responses: p,
            row: (0..n).map(|i| self.rows_seen + i).collect(),
            residual: residuals.data.clone(),
            available: residuals.data.iter().map(|v| !v.is_nan()).collect(),
            ewma: nan.clone(),
            lower_limit: nan.clone(),
            upper_limit: nan.clone(),
            cusum_positive: nan.clone(),
            cusum_negative: nan,
            ewma_alarm: vec![false; n * p],
            cusum_alarm: vec![false; n * p],
            valid_count: vec![0; n * p],
        };
        let o = self.options;
        for i in 0..n {
            for j in 0..p {
                let k = i * p + j;
                let r = residuals.data[k];
                if r.is_nan() {
                    continue;
                }
                let (target, scale) = (self.target[j], self.reference_scale[j]);
                let z = (r - target) / scale;
                self.smoothed[j] = (1.0 - o.lambda) * self.smoothed[j] + o.lambda * z;
                // Start-up variance on the standardised scale.
                self.ewma_variance[j] =
                    (1.0 - o.lambda).powi(2) * self.ewma_variance[j] + o.lambda.powi(2);
                let width = o.limit_multiplier * self.ewma_variance[j].sqrt();
                self.positive_sum[j] = f64::max(0.0, self.positive_sum[j] + z - o.allowance);
                self.negative_sum[j] = f64::min(0.0, self.negative_sum[j] + z + o.allowance);
                self.valid_count[j] += 1;
                out.ewma[k] = target + scale * self.smoothed[j];
                out.lower_limit[k] = target - scale * width;
                out.upper_limit[k] = target + scale * width;
                out.ewma_alarm[k] = self.smoothed[j].abs() > width;
                out.cusum_positive[k] = self.positive_sum[j];
                out.cusum_negative[k] = self.negative_sum[j];
                out.cusum_alarm[k] = self.positive_sum[j] > o.decision_interval
                    || self.negative_sum[j] < -o.decision_interval;
            }
            out.valid_count[i * p..(i + 1) * p].copy_from_slice(&self.valid_count);
        }
        self.rows_seen += n;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    #[test]
    fn recurrences_match_hand_calculation() {
        // ResidualControlChartTest.recurrencesMatchHandCalculation.
        let options = ChartOptions {
            lambda: 0.5,
            limit_multiplier: 2.0,
            allowance: 0.5,
            decision_interval: 2.0,
        };
        let chart = ResidualControlChart::fit(options, &column(&[-1.0, 0.0, 1.0]), None).unwrap();
        let mut next = chart.clone();
        let r = next.update(&column(&[1.0, 2.0, -2.0, -2.0])).unwrap();
        assert_eq!(r.ewma, vec![0.5, 1.25, -0.375, -1.1875]);
        let upper: Vec<f64> = [0.25, 0.3125, 0.328125, 0.33203125]
            .iter()
            .map(|v: &f64| 2.0 * v.sqrt())
            .collect();
        assert_eq!(r.upper_limit, upper);
        assert_eq!(r.cusum_positive, vec![0.5, 2.0, 0.0, 0.0]);
        assert_eq!(r.cusum_negative, vec![0.0, 0.0, -1.5, -3.0]);
        assert_eq!(r.cusum_alarm, vec![false, false, false, true]);
        assert_eq!(r.ewma_alarm, vec![false, true, false, true]);
        assert_eq!(next.rows_seen, 4);
        assert_eq!(chart.rows_seen, 0);
    }

    #[test]
    fn invalid_baselines_and_inputs_fail() {
        let o = ChartOptions::default();
        let id = |r: Result<ResidualControlChart>| r.unwrap_err().id;
        assert_eq!(
            id(ResidualControlChart::fit(o, &column(&[1.0; 5]), None)),
            "patworks:monitoring:ReferenceScale"
        );
        let mut v = vec![f64::NAN];
        v.extend([0.1; 30]);
        assert_eq!(
            id(ResidualControlChart::fit(o, &column(&v), None)),
            "patworks:monitoring:ReferenceScale"
        );
        assert_eq!(
            id(ResidualControlChart::fit(
                o,
                &column(&[f64::NAN, 2.0]),
                None
            )),
            "patworks:monitoring:ReferenceScale"
        );
        let mut chart = ResidualControlChart::fit(o, &column(&[0.0, 1.0]), None).unwrap();
        let wide = Mat::new(1, 2, vec![1.0, 2.0]).unwrap();
        assert_eq!(
            chart.update(&wide).unwrap_err().id,
            "patworks:monitoring:ChartWidth"
        );
        assert_eq!(
            chart.update(&column(&[f64::INFINITY])).unwrap_err().id,
            "patworks:monitoring:Residuals"
        );
    }
}

//! Samples that predict badly whichever samples train the model: Monte
//! Carlo cross-validation (Cao, Liang, Xu, Li and Chen 2010). Port of
//! `patworks.outliers.mccvOutlierMap`.
//!
//! Each of `num_resamples` splits draws a random training subset of the
//! samples (or of whole groups), refits the template on it and records the
//! prediction error `yhat - y` of every left-out sample. Per sample: the
//! number of times it was left out, the mean absolute and signed error, the
//! error SD (N - 1) and RMSE. Cut-offs are `median + z * max(1.482602218505602
//! MAD, eps(max(median, 1)))` over the samples left out at least twice;
//! a sample above the mean-error cut-off is a "y-error-suspect", above the
//! SD cut-off "leverage-sensitive", above both a "joint-outlier".
//!
//! Splits, as PATworks draws them: `perm = randperm(stream, units)`, the
//! first `round(fraction * units)` (at least the model's minimum, at most
//! units - 1; at least 2 groups) train, the rest are held out. PATworks
//! draws split b from substream b of an `mrg32k3a` stream; MATLAB's
//! `mrg32k3a` cannot be reproduced here, so every split is drawn in turn from
//! one `mt19937ar` stream (`RandStream('mt19937ar', Seed=seed)`, randperm as
//! the order of sorted `rand` draws, see [`crate::permutation::randperm`]).
//! The splits are therefore reproducible, but not PATworks' splits.
//!
//! Templates: a plain PLS (a number of components, or a pipeline with no
//! preprocessing) fits `min(A, n_train - 1, p)` components, as PATworks'
//! fast path; a pipeline refits every step that learns from data on each
//! training subset (row-wise steps are applied once, which is the same) and
//! its model with the components it was given; a split it cannot fit is
//! skipped, as PATworks skips a split whose fit fails; when every split
//! fails the first failure is the error ([`ALL_FAILED`]), where PATworks
//! returns a map without errors or flags. A step sees the responses of the
//! training rows only. A step that reads the rows' groups
//! gets those of each subset; PATworks hands every split the metadata of all
//! rows, which such a step refuses, so there every split of it is skipped.

use crate::cv::CvModel;
use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::pls::Pls;
use crate::sort::{sort_f64, sort_usize};
use crate::spectral_distance::spacing;
use crate::supervised_pipeline::{check_groups, one_column, Chain, SplitChain};

/// What is refitted in every split.
#[derive(Clone, Debug)]
pub enum MccvTemplate {
    /// PATworks' integer template or plain PLS: fits min(A, n_train - 1, p).
    PlainPls { components: usize, scale: bool },
    /// A pipeline: a chain of steps, then `model` with `components` (1 for MLR).
    Pipeline {
        chain: Chain,
        model: CvModel,
        components: usize,
    },
}

#[derive(Clone, Debug)]
pub struct MccvOptions {
    pub num_resamples: usize,
    pub sample_fraction: f64,
    /// One group code per sample (any integers), or none.
    pub groups: Option<Vec<usize>>,
    pub threshold_z: f64,
    pub seed: u32,
}

impl Default for MccvOptions {
    fn default() -> Self {
        MccvOptions {
            num_resamples: 250,
            sample_fraction: 0.8,
            groups: None,
            threshold_z: 3.0,
            seed: 2300,
        }
    }
}

#[derive(Clone, Debug)]
pub struct MccvOutlierMap {
    pub test_count: Vec<usize>,
    pub mean_abs_error: Vec<f64>,
    pub mean_signed_error: Vec<f64>,
    pub error_sd: Vec<f64>,
    pub sample_rmse: Vec<f64>,
    /// "inlier", "y-error-suspect", "leverage-sensitive" or "joint-outlier".
    pub category: Vec<&'static str>,
    /// 0-based rows that are not inliers.
    pub flagged: Vec<usize>,
    pub mean_cutoff: f64,
    pub sd_cutoff: f64,
    pub pooled_rmse: f64,
    /// Splits whose fit failed (or gave a non-finite prediction).
    pub failed_splits: usize,
    pub num_train_units: usize,
    pub num_units: usize,
    /// n x B errors (NaN where a sample was in training or the split failed).
    pub errors: Mat,
}

fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    sort_f64(values);
    let n = values.len();
    if n % 2 == 1 {
        values[n / 2]
    } else {
        (values[n / 2 - 1] + values[n / 2]) / 2.0
    }
}

/// PATworks `madCutoff`.
fn mad_cutoff(values: &[f64], z: f64) -> f64 {
    let mut v = values.to_vec();
    let center = median(&mut v);
    let mut deviations: Vec<f64> = values.iter().map(|x| (x - center).abs()).collect();
    let spread = 1.482602218505602 * median(&mut deviations);
    center + z * spread.max(spacing(center.max(1.0)))
}

/// Before the number of splits and the first failure, when no split could be
/// fitted: a caller that words the failure anew finds it behind this.
pub const ALL_FAILED: &str = "No split could be fitted, so there is no map. The first of ";

fn invalid(id: &'static str, message: impl Into<String>) -> Error {
    Error::new(id, message)
}

/// Errors of the held-out rows of one split, or why the fit failed. `split`:
/// the steps of a pipeline template; an error of theirs names a row of `x`.
fn split_errors(
    template: &MccvTemplate,
    split: Option<&SplitChain>,
    x: &Mat,
    y: &[f64],
    step_groups: Option<&[usize]>,
    train: &[usize],
    test: &[usize],
) -> Result<Vec<f64>> {
    let too_many = |count: usize, most: usize| {
        invalid(
            "patworks:regression:TooManyComponents",
            format!(
                "{count} components are more than the {} training rows and the variables allow ({most}).",
                train.len()
            ),
        )
    };
    let yt: Vec<f64> = train.iter().map(|&i| y[i]).collect();
    let predictions = match (template, split) {
        (MccvTemplate::PlainPls { components, scale }, _) => {
            let k = (*components).min(train.len() - 1).min(x.cols);
            if k < 1 {
                return Err(too_many(*components, k));
            }
            Pls::fit(&x.select_rows(train), &yt, k, *scale)?.predict(&x.select_rows(test))?
        }
        (
            MccvTemplate::Pipeline {
                model, components, ..
            },
            Some(split),
        ) => {
            let (fitted, xt) = split.fit(Some(&one_column(y)), step_groups, train)?;
            let xs = split.apply(&fitted, step_groups, test)?;
            let most = train.len().min(xt.cols);
            if !matches!(model, CvModel::Mlr(_)) && *components > most {
                return Err(too_many(*components, most));
            }
            let all = model.fit_predict_all(&xt, &yt, *components, &xs)?;
            all.row(all.rows - 1).to_vec()
        }
        _ => unreachable!("a pipeline template has its split chain"),
    };
    let errors: Vec<f64> = predictions
        .iter()
        .zip(test)
        .map(|(p, &i)| p - y[i])
        .collect();
    if errors.iter().any(|e| !e.is_finite()) {
        return Err(invalid(
            "patworks:outliers:SplitFailed",
            "A prediction is not finite.",
        ));
    }
    Ok(errors)
}

/// mccvOutlierMap of `x` (n x p) and one response `y`. `axis` (one value
/// per column) is passed to the steps of a pipeline template, and
/// `step_groups` (a code per row) to those that read the rows' groups; the
/// splits are drawn by `options.groups`.
pub fn mccv_outlier_map(
    template: &MccvTemplate,
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    step_groups: Option<&[usize]>,
    options: &MccvOptions,
) -> Result<MccvOutlierMap> {
    let n = x.rows;
    if n == 0 || x.cols == 0 || !x.is_finite() || y.iter().any(|v| !v.is_finite()) {
        return Err(invalid(
            "MATLAB:validators:mustBeFinite",
            "X and Y must be nonempty and finite.",
        ));
    }
    if y.len() != n {
        return Err(invalid(
            "patworks:regression:ResponseSize",
            format!("Y must have {n} rows and 1 column."),
        ));
    }
    check_groups(step_groups, n)?;
    if let MccvTemplate::Pipeline { chain, .. } = template {
        if let Some(step) = chain.holds_fitted_model() {
            return Err(invalid(
                "patworks:modelSelection:FittedTemplate",
                format!("{step} holds a PLS model fitted on all its data: a held-out row would have shaped it. Use FoldPLSSelector."),
            ));
        }
    }
    if options.num_resamples < 20 {
        return Err(invalid(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "NumResamples must be at least 20.",
        ));
    }
    if !(options.sample_fraction >= 0.5 && options.sample_fraction <= 0.95) {
        return Err(invalid(
            "MATLAB:validators:mustBeGreaterThanOrEqual",
            "SampleFraction must lie from 0.5 to 0.95.",
        ));
    }
    if !(options.threshold_z.is_finite() && options.threshold_z > 0.0) {
        return Err(invalid(
            "MATLAB:validators:mustBePositive",
            "ThresholdZ must be a positive finite number.",
        ));
    }
    let min_train = match template {
        MccvTemplate::PlainPls { components, .. } => components + 2,
        MccvTemplate::Pipeline { .. } => 4,
    };
    let fraction = options.sample_fraction;
    let (units, members, num_train) = match &options.groups {
        Some(groups) => {
            if groups.len() != n {
                return Err(invalid(
                    "patworks:outliers:GroupMismatch",
                    format!("Groups must have one entry per sample ({n})."),
                ));
            }
            let mut labels: Vec<usize> = Vec::new();
            let mut members: Vec<Vec<usize>> = Vec::new();
            for (i, g) in groups.iter().enumerate() {
                match labels.iter().position(|l| l == g) {
                    Some(k) => members[k].push(i),
                    None => {
                        labels.push(*g);
                        members.push(vec![i]);
                    }
                }
            }
            let units = labels.len();
            if units < 4 {
                return Err(invalid(
                    "patworks:outliers:TooFewGroups",
                    "At least 4 distinct groups are required for grouped MCCV.",
                ));
            }
            let train = 2usize.max((units - 1).min((fraction * units as f64).round() as usize));
            (units, Some(members), train)
        }
        None => {
            if n < min_train + 1 {
                return Err(invalid(
                    "patworks:outliers:TooFewSamples",
                    format!(
                        "{n} samples leave no test sample after the {min_train} training samples the model needs."
                    ),
                ));
            }
            let train = min_train.max((n - 1).min((fraction * n as f64).round() as usize));
            (n, None, train)
        }
    };
    // Row-wise steps once, on every row (they learn nothing from the others).
    let split = match template {
        MccvTemplate::Pipeline { chain, .. } => Some(SplitChain::new(chain, x, axis)?),
        MccvTemplate::PlainPls { .. } => None,
    };
    let b_count = options.num_resamples;
    let mut errors = Mat::new(n, b_count, vec![f64::NAN; n * b_count])?;
    let mut stream = Mt19937::matlab(options.seed);
    let mut failed = 0;
    let mut cause = None;
    for b in 0..b_count {
        let perm = randperm(&mut stream, units);
        let (train, test) = match &members {
            Some(members) => {
                let mut train: Vec<usize> = perm[..num_train]
                    .iter()
                    .flat_map(|&u| members[u].iter().copied())
                    .collect();
                sort_usize(&mut train);
                let mut in_train = vec![false; n];
                train.iter().for_each(|&i| in_train[i] = true);
                let test: Vec<usize> = (0..n).filter(|&i| !in_train[i]).collect();
                (train, test)
            }
            None => {
                let mut train = perm[..num_train].to_vec();
                let mut test = perm[num_train..].to_vec();
                sort_usize(&mut train);
                sort_usize(&mut test);
                (train, test)
            }
        };
        match split_errors(template, split.as_ref(), x, y, step_groups, &train, &test) {
            Ok(e) => {
                for (k, &i) in test.iter().enumerate() {
                    errors.data[i * b_count + b] = e[k];
                }
            }
            Err(error) => {
                failed += 1;
                cause.get_or_insert(error);
            }
        }
    }
    // PATworks returns a map here in which every sample is an inlier.
    if let Some(mut error) = cause.filter(|_| failed == b_count) {
        error.message = format!("{ALL_FAILED}{b_count}: {}", error.message);
        return Err(error);
    }
    let mut count = vec![0usize; n];
    let (mut mae, mut mse, mut sd, mut rmse) =
        (vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    let mut pooled = (0.0, 0usize);
    for i in 0..n {
        let values: Vec<f64> = errors
            .row(i)
            .iter()
            .copied()
            .filter(|v| v.is_finite())
            .collect();
        let k = values.len();
        count[i] = k;
        if k == 0 {
            mae[i] = f64::NAN;
            mse[i] = f64::NAN;
            sd[i] = f64::NAN;
            rmse[i] = f64::NAN;
            continue;
        }
        let kf = k as f64;
        mae[i] = values.iter().map(|v| v.abs()).sum::<f64>() / kf;
        mse[i] = values.iter().sum::<f64>() / kf;
        let squares: f64 = values.iter().map(|v| v * v).sum();
        rmse[i] = (squares / kf).sqrt();
        sd[i] = if k == 1 {
            0.0
        } else {
            (values
                .iter()
                .map(|v| (v - mse[i]) * (v - mse[i]))
                .sum::<f64>()
                / (kf - 1.0))
                .sqrt()
        };
        pooled.0 += squares;
        pooled.1 += k;
    }
    let valid: Vec<bool> = (0..n)
        .map(|i| count[i] >= 2 && mae[i].is_finite() && sd[i].is_finite())
        .collect();
    let pick = |v: &[f64]| -> Vec<f64> { (0..n).filter(|&i| valid[i]).map(|i| v[i]).collect() };
    let mean_cutoff = mad_cutoff(&pick(&mae), options.threshold_z);
    let sd_cutoff = mad_cutoff(&pick(&sd), options.threshold_z);
    let category: Vec<&'static str> = (0..n)
        .map(|i| {
            let high_mean = valid[i] && mae[i] > mean_cutoff;
            let high_sd = valid[i] && sd[i] > sd_cutoff;
            match (high_mean, high_sd) {
                (true, true) => "joint-outlier",
                (true, false) => "y-error-suspect",
                (false, true) => "leverage-sensitive",
                (false, false) => "inlier",
            }
        })
        .collect();
    Ok(MccvOutlierMap {
        flagged: (0..n).filter(|&i| category[i] != "inlier").collect(),
        test_count: count,
        mean_abs_error: mae,
        mean_signed_error: mse,
        error_sd: sd,
        sample_rmse: rmse,
        category,
        mean_cutoff,
        sd_cutoff,
        pooled_rmse: (pooled.0 / pooled.1 as f64).sqrt(),
        failed_splits: failed,
        num_train_units: num_train,
        num_units: units,
        errors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_too_few_samples_for_the_model() {
        // AuditNumericsFixesTest.mccvOutlierMapRejectsTooFewSamplesForTheModel
        for rows in [12usize, 11] {
            let x: Vec<f64> = (0..rows)
                .flat_map(|i| (0..30).map(move |j| ((j * 12 + i + 1) as f64).sin()))
                .collect();
            let x = Mat::new(rows, 30, x).unwrap();
            let y: Vec<f64> = (1..=rows).map(|i| (i as f64).cos()).collect();
            let template = MccvTemplate::PlainPls {
                components: 10,
                scale: false,
            };
            let options = MccvOptions {
                num_resamples: 20,
                ..Default::default()
            };
            let e = mccv_outlier_map(&template, &x, &y, None, None, &options).unwrap_err();
            assert_eq!(e.id, "patworks:outliers:TooFewSamples");
        }
    }

    #[test]
    fn a_map_without_a_single_split_is_an_error_with_the_first_cause() {
        use crate::json::Value;
        // Row 5 is flat, so MSC fails with it among the training rows and among
        // the held-out ones: in every split.
        let x: Vec<f64> = (0..12)
            .flat_map(|i| {
                (0..6).map(move |j| if i == 5 { 2.0 } else { ((j * 5 + i * 3) as f64).sin() })
            })
            .collect();
        let x = Mat::new(12, 6, x).unwrap();
        let y: Vec<f64> = (0..12).map(|i| (i as f64).cos()).collect();
        let steps = Value::parse(r#"[{"op":"msc"}]"#).unwrap();
        let chain = Chain::from_json_with(&steps, &[]).unwrap();
        let template = MccvTemplate::Pipeline { chain, model: CvModel::Pls { scale: false }, components: 2 };
        let options = MccvOptions { num_resamples: 20, ..Default::default() };
        let e = mccv_outlier_map(&template, &x, &y, None, None, &options).unwrap_err();
        assert_eq!((e.id, e.row), ("patworks:preprocessing:FlatSpectrum", Some(5)));
        let said = format!("{ALL_FAILED}20: MSC is undefined for a flat spectrum: row 5 (0-based).");
        assert_eq!(e.message, said);
    }
}

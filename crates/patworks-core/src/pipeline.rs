//! Preprocessing chains (the transformer part of `patworks.Pipeline`) and
//! cross-validation of a chain followed by a regression model (PLS, PCR or
//! MLR, see [`CvModel`]).
//!
//! In a cross-validation, the leading row-wise steps (see
//! `Step::is_rowwise`) are fitted once on all rows: they learn nothing from
//! other samples, so this gives the same numbers as refitting them per fold
//! and saves the work. Everything from the first step that learns from the
//! data (MSC, column scaling) onwards is fitted on each fold's training rows
//! alone and only applied to its held-out rows.

use crate::cv::{check_folds, run_folds, CvModel, CvResult};
use crate::error::{Error, Result};
use crate::json::Value;
use crate::matrix::Mat;
use crate::preprocess::{physical, Fitted, IntensityUnit, Step};
use crate::snv::{is_flat, is_flat_where_weighted};
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Preprocessing {
    pub steps: Vec<Step>,
}

/// A fitted chain.
#[derive(Clone, Debug)]
pub struct FittedPreprocessing {
    /// (Shared with [`FittedPreprocessing::first`].)
    pub fitted: Vec<Rc<Fitted>>,
    /// Width of the data the chain was fitted on.
    pub columns_in: usize,
    /// Input columns that reach the output, in order (all of them unless a
    /// selector drops some).
    pub kept: Vec<usize>,
    /// The axis of the output, when an axis was given.
    pub axis: Option<Vec<f64>>,
    /// The axis that was given.
    axis_in: Option<Vec<f64>>,
}

/// `kept` and `axis` after the fitted step `f`.
fn narrow(f: &Fitted, kept: &mut Vec<usize>, axis: &mut Option<Vec<f64>>) {
    if let Some(columns) = f.kept_columns() {
        *kept = columns.iter().map(|c| kept[*c]).collect();
        // A selector given its own Axis passes it on when the data had none
        // (PATworks transformMetadata).
        let input_axis = axis.take().or_else(|| f.own_axis().map(<[f64]>::to_vec));
        *axis = input_axis.map(|a| columns.iter().map(|c| a[*c]).collect());
    }
}

/// Why IntensityConverter gave no finite number in a row: the first value of
/// `input` at fault, and where it stands on `axis` (or counted from 0).
fn unconverted(input: &[f64], output: &[f64], unit: IntensityUnit, axis: Option<&[f64]>) -> String {
    let j = output.iter().position(|v| !v.is_finite()).unwrap_or(0);
    let (name, limit) = physical(unit).unwrap_or(("value", "so far from 0"));
    let place = match axis {
        Some(a) => format!("at {}", a[j]),
        None => format!("of variable {j} (counted from 0)"),
    };
    let value = input[j];
    if value.abs() > 1e12 {
        return format!("the {name} {value:e} {place} cannot be converted: it is too large. Correct or leave out the spectrum, or check that InputUnit is what was measured.");
    }
    format!(
        "the {name} {} {place} cannot be converted: there is no such conversion {limit}. Correct or leave out the spectrum, or check that InputUnit is what was measured.",
        value
    )
}

/// A spectrum a scatter correction cannot take; `web/patworks.js`
/// (`preprocessError`) reads these words.
fn undefined(step: &Step, spectrum: &str, i: usize) -> Error {
    Error::new(
        "patworks:preprocessing:FlatSpectrum",
        format!(
            "{} is undefined for a {spectrum}: row {i} (0-based).",
            step.name()
        ),
    )
}

/// SNV, MSC, EMSC and min-max range normalisation of a flat spectrum are
/// undefined; rounding can hide that (a constant row of 0.1 need not give
/// NaN), so the input is checked first, before a step learns from it. MSC and
/// EMSC read only the channels whose weight is not 0.
fn check_input(x: &Mat, step: &Step) -> Result<()> {
    let weights = match step {
        Step::Snv | Step::RangeNormalizer { use_min: true } => None,
        Step::Msc { weights, .. } | Step::Emsc { weights, .. } => {
            weights.as_ref().filter(|w| w.len() == x.cols)
        }
        _ => return Ok(()),
    };
    for i in 0..x.rows {
        if is_flat(x.row(i)) {
            return Err(undefined(step, "flat spectrum", i));
        }
        if weights.is_some_and(|w| is_flat_where_weighted(x.row(i), w)) {
            return Err(undefined(
                step,
                "spectrum that is flat on the channels it uses",
                i,
            ));
        }
    }
    Ok(())
}

/// Error naming the first row with a NaN or infinite value in `x`, which
/// `fitted` made of `input`, whose axis is `axis`.
fn check_output(input: &Mat, x: &Mat, fitted: &Fitted, axis: Option<&[f64]>) -> Result<()> {
    let step = &fitted.step;
    if let Some(i) = (0..x.rows).find(|&i| x.row(i).iter().any(|v| !v.is_finite())) {
        if fitted.slope_is_undefined(input.row(i)) {
            return Err(undefined(
                step,
                "spectrum without a slope against the reference",
                i,
            ));
        }
        if let Step::IntensityConverter { input: unit, .. } = step {
            return Err(Error::new(
                "patworks:preprocessing:NonFiniteOutput",
                format!(
                    "{} gave NaN or infinite values in row {i} (0-based): {}",
                    step.name(),
                    unconverted(input.row(i), x.row(i), *unit, axis)
                ),
            ));
        }
        return Err(Error::new(
            "patworks:preprocessing:NonFiniteOutput",
            format!(
                "{} gave NaN or infinite values in row {i} (0-based), for example from a flat spectrum or a zero norm.",
                step.name()
            ),
        ));
    }
    Ok(())
}

/// The axis of `x`, if any, has one value per column.
pub(crate) fn check_axis(x: &Mat, axis: Option<&[f64]>) -> Result<()> {
    if axis.is_some_and(|a| a.len() != x.cols) {
        return Err(Error::new(
            "patworks:preprocessing:InvalidAxis",
            "The axis must have one value per variable.",
        ));
    }
    Ok(())
}

impl Preprocessing {
    pub fn new(steps: Vec<Step>) -> Self {
        Preprocessing { steps }
    }

    /// A JSON array of step objects (see `Step::from_json`).
    pub fn from_json(value: &Value) -> Result<Self> {
        let items = value.as_array().ok_or_else(|| {
            Error::new(
                "patworks:preprocessing:InvalidOption",
                "Preprocessing must be a list of steps.",
            )
        })?;
        Ok(Preprocessing {
            steps: items.iter().map(Step::from_json).collect::<Result<_>>()?,
        })
    }

    /// Number of leading row-wise steps.
    pub fn rowwise_prefix(&self) -> usize {
        self.steps.iter().take_while(|s| s.is_rowwise()).count()
    }

    /// Fit every step on `x` in turn (each on the previous step's output)
    /// and return the fitted chain with the transformed `x`.
    pub fn fit_transform(
        &self,
        x: &Mat,
        axis: Option<&[f64]>,
    ) -> Result<(FittedPreprocessing, Mat)> {
        self.fit_transform_with(x, axis, None)
    }

    /// `fit_transform`, the first step fitted from precomputed criteria
    /// (`Step::fit_with_criteria`: the rows `x` holds of the matrix they
    /// were computed on).
    fn fit_transform_with(
        &self,
        x: &Mat,
        axis: Option<&[f64]>,
        first_criteria: Option<(&Mat, &[usize])>,
    ) -> Result<(FittedPreprocessing, Mat)> {
        check_axis(x, axis)?;
        // The input is borrowed until the first step makes a new matrix.
        let mut owned: Option<Mat> = None;
        let mut kept: Vec<usize> = (0..x.cols).collect();
        let mut current_axis = axis.map(<[f64]>::to_vec);
        let mut fitted = Vec::with_capacity(self.steps.len());
        for (k, step) in self.steps.iter().enumerate() {
            let input = owned.as_ref().unwrap_or(x);
            check_input(input, step)?;
            let f = match first_criteria {
                Some((criteria, rows)) if k == 0 => {
                    step.fit_with_criteria(input, current_axis.as_deref(), criteria, rows)?
                }
                _ => step.fit(input, current_axis.as_deref())?,
            };
            let output = f.transform(input)?;
            check_output(input, &output, &f, current_axis.as_deref())?;
            owned = Some(output);
            narrow(&f, &mut kept, &mut current_axis);
            fitted.push(Rc::new(f));
        }
        let current = owned.unwrap_or_else(|| x.clone());
        Ok((
            FittedPreprocessing {
                fitted,
                columns_in: x.cols,
                kept,
                axis: current_axis,
                axis_in: axis.map(<[f64]>::to_vec),
            },
            current,
        ))
    }
}

impl FittedPreprocessing {
    /// Every step as stages of an exported model, numbered from `first`
    /// (1-based) in refusals.
    pub fn portable_stages(&self, first: usize) -> Result<Vec<crate::preprocess::portable::Stage>> {
        let mut stages = Vec::new();
        for (k, f) in self.fitted.iter().enumerate() {
            stages.extend(f.portable_stages(first + k)?);
        }
        Ok(stages)
    }

    /// What the steps learned, for those that tell it ([`Fitted::learned`]):
    /// JSON objects `{op, step, ...}` of lists, each followed by a comma, the
    /// first step having the place `first`.
    pub fn learned(&self, first: usize) -> String {
        let mut told = String::new();
        for (k, f) in self.fitted.iter().enumerate() {
            let learned = f.learned();
            if learned.is_empty() {
                continue;
            }
            told.push_str(&format!("{{\"op\":\"{}\",\"step\":[{}]", f.step.name(), first + k));
            for (name, values) in &learned {
                // (They are finite; Debug is the shortest text that reads back.)
                told.push_str(&format!(",\"{name}\":{values:?}"));
            }
            told.push_str("},");
        }
        told
    }

    /// The first `count` steps, fitted as they are here (all of them when
    /// there are fewer): PATworks' `transformThrough`.
    pub fn first(&self, count: usize) -> FittedPreprocessing {
        let mut out = FittedPreprocessing {
            fitted: self.fitted.iter().take(count).cloned().collect(),
            columns_in: self.columns_in,
            kept: (0..self.columns_in).collect(),
            axis: self.axis_in.clone(),
            axis_in: self.axis_in.clone(),
        };
        for f in &out.fitted {
            narrow(f, &mut out.kept, &mut out.axis);
        }
        out
    }

    pub fn transform(&self, x: &Mat) -> Result<Mat> {
        if x.cols != self.columns_in {
            return Err(Error::new(
                "patworks:estimator:FeatureMismatch",
                format!(
                    "Expected {} variables, received {}.",
                    self.columns_in, x.cols
                ),
            ));
        }
        let mut owned: Option<Mat> = None;
        for (k, f) in self.fitted.iter().enumerate() {
            let input = owned.as_ref().unwrap_or(x);
            check_input(input, &f.step)?;
            let output = f.transform(input)?;
            if output.data.iter().any(|v| !v.is_finite()) {
                check_output(input, &output, f, self.first(k).axis.as_deref())?;
            }
            owned = Some(output);
        }
        Ok(owned.unwrap_or_else(|| x.clone()))
    }

    pub fn output_columns(&self) -> usize {
        self.kept.len()
    }
}

/// An error from rows `rows` of the data, naming the row of the whole data.
pub(crate) fn remap_row(error: Error, rows: &[usize]) -> Error {
    error.remap_rows(rows)
}

/// Cross-validate `preprocessing` followed by PLS with 1..`max_components`
/// latent variables (see `cross_validate_pls`). Steps that learn from the
/// data are fitted inside each fold.
pub fn cross_validate_pipeline_pls(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    preprocessing: &Preprocessing,
    fold_ids: &[usize],
    max_components: usize,
    scale: bool,
) -> Result<CvResult> {
    cross_validate_pipeline(
        x,
        y,
        axis,
        preprocessing,
        fold_ids,
        &CvModel::Pls { scale },
        max_components,
    )
}

/// Cross-validate `preprocessing` followed by `model` with
/// 1..`max_components` components (1 for MLR). Steps that learn from the
/// data are fitted inside each fold.
pub fn cross_validate_pipeline(
    x: &Mat,
    y: &[f64],
    axis: Option<&[f64]>,
    preprocessing: &Preprocessing,
    fold_ids: &[usize],
    model: &CvModel,
    max_components: usize,
) -> Result<CvResult> {
    model.check_components(max_components)?;
    let split = preprocessing.rowwise_prefix();
    let prefix = Preprocessing::new(preprocessing.steps[..split].to_vec());
    let rest = Preprocessing::new(preprocessing.steps[split..].to_vec());
    let (prefix_fit, x_prefixed) = prefix.fit_transform(x, axis)?;
    // A Whittaker lambda chosen on the calibration rows, first after the
    // row-wise prefix: every row's criteria once, summed over each fold's
    // training rows (the same choice as searching each fold again).
    let criteria = match rest.steps.first() {
        Some(step) => step.calibration_criteria(&x_prefixed)?,
        None => None,
    };
    let all: Vec<usize> = (0..x.rows).collect();
    // The full model: the rest fitted on all rows.
    let (_, full) = rest.fit_transform_with(
        &x_prefixed,
        prefix_fit.axis.as_deref(),
        criteria.as_ref().map(|c| (c, all.as_slice())),
    )?;
    let num_folds = check_folds(x.rows, full.cols, y.len(), fold_ids, max_components)?;
    let prefix_axis = prefix_fit.axis.clone();
    run_folds(
        y,
        fold_ids,
        num_folds,
        max_components,
        model,
        &mut |train, test| {
            let train_rows = x_prefixed.select_rows(train);
            let test_rows = x_prefixed.select_rows(test);
            if rest.steps.is_empty() {
                return Ok((train_rows, test_rows));
            }
            let (fold_fit, train_out) = rest
                .fit_transform_with(
                    &train_rows,
                    prefix_axis.as_deref(),
                    criteria.as_ref().map(|c| (c, train)),
                )
                .map_err(|e| remap_row(e, train))?;
            let test_out = fold_fit
                .transform(&test_rows)
                .map_err(|e| remap_row(e, test))?;
            Ok((train_out, test_out))
        },
        Some(&full),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cv::cross_validate_pls;
    use crate::pls::Pls;
    use crate::snv::snv;
    use crate::splits::{make_fold_ids, SplitMethod};

    fn spectra(n: usize, p: usize) -> (Mat, Vec<f64>) {
        let mut state = 5u64;
        let mut next = || {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
        };
        let mut data = Vec::with_capacity(n * p);
        let mut y = Vec::with_capacity(n);
        for _ in 0..n {
            let (a, b, scatter, offset) = (next(), next(), 1.0 + 0.3 * next(), 0.2 * next());
            for j in 0..p {
                let t = j as f64 / p as f64;
                let band = a * (-((t - 0.3) / 0.05).powi(2)).exp()
                    + b * (-((t - 0.7) / 0.08).powi(2)).exp();
                data.push(scatter * (1.0 + band) + offset + 0.001 * next());
            }
            y.push(2.0 * a - b);
        }
        (Mat::new(n, p, data).unwrap(), y)
    }

    fn steps(json: &str) -> Preprocessing {
        Preprocessing::from_json(&Value::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn snv_chain_cv_equals_the_existing_snv_path() {
        let (x, y) = spectra(30, 50);
        let folds = make_fold_ids(30, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
        let via_pipeline = cross_validate_pipeline_pls(
            &x,
            &y,
            None,
            &steps(r#"[{"step":"SNV"}]"#),
            &folds,
            4,
            false,
        )
        .unwrap();
        let direct = cross_validate_pls(&snv(&x).unwrap(), &y, &folds, 4, false).unwrap();
        assert_eq!(
            via_pipeline.out_of_fold_predictions.data,
            direct.out_of_fold_predictions.data
        );
        assert_eq!(via_pipeline.rmsec, direct.rmsec);
    }

    #[test]
    fn stateful_steps_are_fitted_inside_each_fold() {
        let (x, y) = spectra(30, 50);
        let folds = make_fold_ids(30, SplitMethod::Contiguous, 3).unwrap();
        let chain = steps(
            r#"[{"step":"SavGol","Window":7,"PolyOrder":2,"Derivative":1},{"step":"MSC"},{"step":"MeanCenter"}]"#,
        );
        assert_eq!(chain.rowwise_prefix(), 1);
        let cv = cross_validate_pipeline_pls(&x, &y, None, &chain, &folds, 3, false).unwrap();
        // Fold 1 by hand: MSC's reference from the training rows only.
        let train: Vec<usize> = (0..30).filter(|i| folds[*i] != 1).collect();
        let test: Vec<usize> = (0..30).filter(|i| folds[*i] == 1).collect();
        let (fitted, x_train) = chain.fit_transform(&x.select_rows(&train), None).unwrap();
        let x_test = fitted.transform(&x.select_rows(&test)).unwrap();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let model = Pls::fit(&x_train, &y_train, 3, false).unwrap();
        let expected = model.predict_all_components(&x_test).unwrap();
        for a in 0..3 {
            for (k, i) in test.iter().enumerate() {
                let got = cv.out_of_fold_predictions.get(a, *i);
                assert!(
                    (got - expected.get(a, k)).abs() < 1e-12 * (1.0 + got.abs()),
                    "lv {a} row {i}"
                );
            }
        }
        // And it differs from fitting MSC on all rows first (the leak).
        let (_, leaked) = chain.fit_transform(&x, None).unwrap();
        let leaky = cross_validate_pls(&leaked, &y, &folds, 3, false).unwrap();
        assert_ne!(
            leaky.out_of_fold_predictions.data,
            cv.out_of_fold_predictions.data
        );
    }

    #[test]
    fn pcr_after_msc_is_refitted_inside_each_fold() {
        use crate::linear::RegressionOptions;
        use crate::pcr::Pcr;
        let (x, y) = spectra(30, 50);
        let folds = make_fold_ids(30, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
        let chain = steps(r#"[{"step":"MSC"}]"#);
        let model = CvModel::Pcr(RegressionOptions::default());
        let cv = cross_validate_pipeline(&x, &y, None, &chain, &folds, &model, 4).unwrap();
        let train: Vec<usize> = (0..30).filter(|i| folds[*i] != 3).collect();
        let test: Vec<usize> = (0..30).filter(|i| folds[*i] == 3).collect();
        let (fitted, x_train) = chain.fit_transform(&x.select_rows(&train), None).unwrap();
        let x_test = fitted.transform(&x.select_rows(&test)).unwrap();
        let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
        let pcr = Pcr::fit(&x_train, &y_train, 4, RegressionOptions::default()).unwrap();
        let expected = pcr.predict_all_components(&x_test).unwrap();
        for a in 0..4 {
            for (k, i) in test.iter().enumerate() {
                assert_eq!(cv.out_of_fold_predictions.get(a, *i), expected.get(a, k));
            }
        }
    }

    #[test]
    fn a_calibration_lambda_is_searched_once_and_chosen_per_fold() {
        // The criteria computed once on all rows give each fold the lambda
        // that searching the fold's own rows gives: same predictions as
        // refitting the chain by hand in every fold.
        let (x, y) = spectra(24, 40);
        let folds = make_fold_ids(24, SplitMethod::Venetian { block_size: 1 }, 4).unwrap();
        let chain = steps(
            r#"[{"step":"WhittakerFilter","Lambda":"gcv","LambdaScope":"calibration","LambdaGrid":[0.01,0.1,1,10,100,1000]},{"step":"MeanCenter"}]"#,
        );
        assert_eq!(chain.rowwise_prefix(), 0);
        let cv = cross_validate_pipeline_pls(&x, &y, None, &chain, &folds, 3, false).unwrap();
        let mut lambdas = Vec::new();
        for fold in 0..4 {
            let train: Vec<usize> = (0..24).filter(|i| folds[*i] != fold).collect();
            let test: Vec<usize> = (0..24).filter(|i| folds[*i] == fold).collect();
            let (fitted, x_train) = chain.fit_transform(&x.select_rows(&train), None).unwrap();
            lambdas.push(fitted.fitted[0].fitted_lambda().unwrap());
            let x_test = fitted.transform(&x.select_rows(&test)).unwrap();
            let y_train: Vec<f64> = train.iter().map(|i| y[*i]).collect();
            let model = Pls::fit(&x_train, &y_train, 3, false).unwrap();
            let expected = model.predict_all_components(&x_test).unwrap();
            for a in 0..3 {
                for (k, i) in test.iter().enumerate() {
                    assert_eq!(cv.out_of_fold_predictions.get(a, *i), expected.get(a, k));
                }
            }
        }
        assert!(lambdas.iter().all(|l| *l > 0.0), "{lambdas:?}");
    }

    #[test]
    fn selectors_carry_the_axis_and_the_kept_columns() {
        let (x, _) = spectra(4, 20);
        let axis: Vec<f64> = (0..20).map(|j| 1000.0 + 10.0 * j as f64).collect();
        let chain = steps(
            r#"[{"step":"RangeSelector","Start":1050,"End":1100},{"step":"IndexSelector","Features":[0,-1]}]"#,
        );
        let (fitted, out) = chain.fit_transform(&x, Some(&axis)).unwrap();
        assert_eq!(fitted.kept, vec![5, 10]);
        assert_eq!(fitted.axis.as_deref(), Some(&[1050.0, 1100.0][..]));
        assert_eq!(out.cols, 2);
        assert_eq!(out.get(2, 1), x.get(2, 10));
    }

    #[test]
    fn fold_errors_name_the_row_of_the_whole_data() {
        let error = remap_row(
            Error::new(
                "patworks:preprocessing:NonFiniteOutput",
                "X gave NaN in row 2 (0-based), e.g.",
            ),
            &[4, 9, 13],
        );
        assert_eq!(error.message, "X gave NaN in row 13 (0-based), e.g.");
    }

    #[test]
    fn a_selector_passes_its_own_axis_on() {
        let (x, _) = spectra(2, 20);
        let axis: Vec<f64> = (0..20).map(|j| 1000.0 + 10.0 * j as f64).collect();
        let json = format!(
            r#"[{{"step":"RangeSelector","Axis":{axis:?},"Start":1050,"End":1100}},{{"step":"RangeSelector","Start":1060,"End":1080}}]"#
        );
        let (fitted, out) = steps(&json).fit_transform(&x, None).unwrap();
        assert_eq!(fitted.kept, vec![6, 7, 8]);
        assert_eq!(fitted.axis.as_deref(), Some(&[1060.0, 1070.0, 1080.0][..]));
        assert_eq!(out.cols, 3);
        let median = steps(r#"[{"step":"MedianFilter","Window":3}]"#);
        let nan = Mat::new(1, 5, vec![1.0, 2.0, f64::NAN, 4.0, 5.0]).unwrap();
        assert_eq!(
            median.fit_transform(&nan, None).unwrap_err().id,
            "patworks:preprocessing:NonFiniteOutput"
        );
    }

    #[test]
    fn zero_rows_and_short_interp_data() {
        let (x, _) = spectra(10, 6);
        let across = steps(r#"[{"step":"SavGol","Window":3,"Dimension":1}]"#);
        let (fitted, _) = across.fit_transform(&x, None).unwrap();
        assert_eq!(
            fitted
                .transform(&Mat::new(0, 6, vec![]).unwrap())
                .unwrap()
                .rows,
            0
        );
        let interp = steps(
            r#"[{"step":"SavGol","Window":5,"PolyOrder":2,"Derivative":1,"PaddingMode":"interp","Dimension":1}]"#,
        );
        let (fitted, _) = interp.fit_transform(&x, None).unwrap();
        let error = fitted.transform(&x.select_rows(&[0, 1, 2])).unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:WindowTooLong");
        let folds = vec![0, 1, 0, 1, 0, 1, 0, 1, 0, u32::MAX as usize];
        let error = cross_validate_pipeline_pls(
            &x,
            &[1.0; 10],
            None,
            &Preprocessing::default(),
            &folds,
            1,
            false,
        )
        .unwrap_err();
        assert_eq!(error.id, "patworks:modelSelection:InvalidSplits");
    }

    #[test]
    fn a_flat_spectrum_names_its_row() {
        let mut x = spectra(5, 10).0;
        x.row_mut(3).fill(1.0);
        let error = steps(r#"[{"step":"SNV"}]"#)
            .fit_transform(&x, None)
            .unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:FlatSpectrum");
        assert!(error.message.contains("row 3"), "{}", error.message);
        // A zero-norm row after a selector: generic non-finite output.
        let mut y = spectra(5, 10).0;
        y.row_mut(2).fill(0.0);
        let error = steps(r#"[{"step":"VectorNormalizer"}]"#)
            .fit_transform(&y, None)
            .unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:NonFiniteOutput");
        assert!(error.message.contains("row 2"), "{}", error.message);
    }
}

//! The imputer of gaps from a PCA (`pca_imputer`) against
//!
//! - what PATworks' own tests state (`impute_patworks.json`,
//!   tools/extract_impute_fixtures.py): settings, limits and identifiers; the
//!   data of those tests come from MATLAB's randn stream and are replaced by
//!   others of the same make;
//! - an independent calculation in NumPy (`impute_reference.json`,
//!   tools/make_impute_reference.py): the iteration through eigenvectors, new
//!   rows by a least-squares regression per row as the MATLAB test writes it.
//!   The limits are PATworks' (1e-12 for one iteration, 1e-11 for new rows)
//!   on the small data, and 1e-10 of beer's absorbances (up to 3.5) and of
//!   what is iterated to the end; the numbers of iterations must be equal.
//!   Observed: 1.2e-14 at most on the small data, 3.2e-14 on beer;
//! - what must hold whatever the numbers are: observed values bit for bit, a
//!   row filled as it is alone.

mod common;

use common::{assert_close, flat, load, load_beer, matrix};
use patworks_core::pca_imputer::{PcaImputer, PcaImputerOptions, NAME};
use patworks_core::Mat;
use serde_json::Value;

fn options(value: &Value) -> PcaImputerOptions {
    let defaults = PcaImputerOptions::default();
    PcaImputerOptions {
        num_components: value["numComponents"].as_u64().map_or(defaults.num_components, |v| v as usize),
        max_iterations: value["maxIterations"].as_u64().map_or(defaults.max_iterations, |v| v as usize),
        tolerance: value["tolerance"].as_f64().unwrap_or(defaults.tolerance),
    }
}

fn components(num_components: usize) -> PcaImputerOptions {
    PcaImputerOptions { num_components, ..PcaImputerOptions::default() }
}

/// NaN in `columns` of every `every`-th row from `from`.
fn cut(x: &mut Mat, from: usize, every: usize, columns: std::ops::Range<usize>) {
    for i in (from..x.rows).step_by(every) {
        x.row_mut(i)[columns.clone()].fill(f64::NAN);
    }
}

/// The complete small data and the same with their gaps.
fn small(upstream: &Value, reference: &Value) -> (Mat, Mat) {
    let full = matrix(&reference["small"]["full"]);
    let mut x = full.clone();
    for gap in upstream["data"]["gaps"].as_array().unwrap() {
        let of = |name: &str| gap[name].as_u64().unwrap() as usize;
        cut(&mut x, of("from"), of("every"), of("column")..of("column") + 1);
    }
    (full, x)
}

/// The values of `filled` where `x` has a gap, by rows.
fn in_gaps(x: &Mat, filled: &Mat) -> Vec<f64> {
    x.data.iter().zip(&filled.data).filter(|(v, _)| v.is_nan()).map(|(_, f)| *f).collect()
}

/// Whether every observed value of `x` is in `filled` bit for bit.
fn observed_kept(x: &Mat, filled: &Mat) -> bool {
    x.data.iter().zip(&filled.data).all(|(v, f)| v.is_nan() || v.to_bits() == f.to_bits())
}

#[test]
fn what_patworks_tests_state() {
    let (upstream, reference) = (load("impute_patworks.json"), load("impute_reference.json"));
    let (full, x) = small(&upstream, &reference);

    // calibrationGapsTakeTheValuesOfTheIteration
    let (case, expect) = (&upstream["iteration"], &reference["small"]["once"]);
    let limit = case["tolerance"].as_f64().unwrap();
    let (fitted, filled) = PcaImputer::fit(&x, &options(&case["options"])).unwrap();
    assert_close("one iteration", &in_gaps(&x, &filled), &flat(&expect["filled"]), limit, 0.0);
    assert_close("the means after it", &filled.column_means(), &flat(&expect["mean"]), limit, 0.0);
    assert!(observed_kept(&x, &filled) && !fitted.converged());
    let (again, _) = fitted.transform(&x).unwrap();
    let apart: f64 = in_gaps(&x, &again).iter().zip(in_gaps(&x, &filled)).map(|(a, b)| (a - b).powi(2)).sum();
    assert!(apart.sqrt() > case["againMoreThan"].as_f64().unwrap(), "{apart}");

    // newRowsAreFilledByTrimmedScoreRegression
    let case = &upstream["newRows"];
    let (fitted, untouched) = PcaImputer::fit(&full, &options(&case["options"])).unwrap();
    assert!(fitted.converged() && untouched.data == full.data);
    assert_eq!((fitted.report.num_iterations, fitted.report.termination_reason), (0, "complete-data"));
    assert_eq!(fitted.transform(&full).unwrap().0.data, full.data);
    let mut query = full.select_rows(&(0..case["rows"].as_u64().unwrap() as usize).collect::<Vec<_>>());
    query.data.iter_mut().for_each(|v| *v = case["times"].as_f64().unwrap() * *v + case["plus"].as_f64().unwrap());
    for j in flat(&case["missing"]) {
        cut(&mut query, 0, 1, j as usize..j as usize + 1);
    }
    let (filled, ill) = fitted.transform(&query).unwrap();
    assert!(ill.is_empty() && observed_kept(&query, &filled));
    let expect = matrix(&reference["small"]["newRows"]["filled"]);
    assert_close("new rows", &filled.data, &expect.data, case["tolerance"].as_f64().unwrap(), 0.0);
    for i in 0..query.rows {
        assert_eq!(fitted.transform(&query.select_rows(&[i])).unwrap().0.data, filled.row(i), "row {i} alone");
    }

    // dataThatCannotBeImputedAreRejected
    let ids = &upstream["refusals"];
    let refused = |x: &Mat, k: usize| PcaImputer::fit(x, &components(k)).unwrap_err();
    let mut empty_row = x.clone();
    cut(&mut empty_row, 0, x.rows, 0..x.cols);
    assert_eq!(refused(&empty_row, 2).id, ids["emptyRow"].as_str().unwrap());
    let mut empty_column = x.clone();
    cut(&mut empty_column, 0, 1, 0..1);
    assert_eq!(refused(&empty_column, 2).id, ids["emptyColumn"].as_str().unwrap());
    let mut one = full.clone();
    cut(&mut one, 1, x.rows, 1..2);
    let error = refused(&one, full.cols);
    assert_eq!(error.id, ids["fullRank"].as_str().unwrap());
    assert!(error.message.contains("= 9, here from 36 calibration rows of 9 variables; got 9"), "{}", error.message);
    let (fitted, _) = PcaImputer::fit(&one, &components(2)).unwrap();
    let error = fitted.transform(&empty_row).unwrap_err();
    assert_eq!((error.id, error.row), (ids["emptyRow"].as_str().unwrap(), Some(0)));
    let narrow = Mat::new(1, 3, vec![1.0; 3]).unwrap();
    assert_eq!(fitted.transform(&narrow).unwrap_err().id, ids["otherWidth"].as_str().unwrap());
}

#[test]
fn the_calculation_in_numpy() {
    let (upstream, reference) = (load("impute_patworks.json"), load("impute_reference.json"));
    let (_, x) = small(&upstream, &reference);
    let expect = &reference["small"]["settled"];
    let (fitted, filled) = PcaImputer::fit(&x, &components(2)).unwrap();
    assert_eq!(fitted.report.num_iterations as u64, expect["numIterations"].as_u64().unwrap());
    assert_close("settled", &in_gaps(&x, &filled), &flat(&expect["filled"]), 1e-10, 0.0);
    assert_close("the calibration rows again", &in_gaps(&x, &fitted.transform(&x).unwrap().0), &flat(&expect["again"]), 1e-10, 0.0);

    let (beer, expect) = (load_beer(), &reference["beer"]);
    let rows = |set: &str| matrix(&beer[set]["X"]);
    let (mut x, mut new) = (rows("calibration"), rows("test"));
    for (rows, band) in [&mut x, &mut new].into_iter().zip(expect["bands"].as_array().unwrap()) {
        let columns = flat(&band["columns"]);
        let of = |name: &str| band[name].as_u64().unwrap() as usize;
        cut(rows, of("from"), of("every"), columns[0] as usize..columns[1] as usize);
    }
    let every = expect["every"].as_u64().unwrap() as usize;
    let thinned = |x: &Mat, filled: &Mat| in_gaps(x, filled).into_iter().step_by(every).collect::<Vec<_>>();
    for case in expect["cases"].as_array().unwrap() {
        let name = format!("beer, {} components", case["numComponents"]);
        let (fitted, filled) = PcaImputer::fit(&x, &options(case)).unwrap();
        assert_eq!(fitted.report.num_iterations as u64, case["numIterations"].as_u64().unwrap(), "{name}");
        assert!(fitted.converged() && fitted.not_converged("", "").is_none());
        assert_close(&name, &thinned(&x, &filled), &flat(&case["filled"]), 1e-10, 0.0);
        let (filled, ill) = fitted.transform(&new).unwrap();
        assert!(ill.is_empty() && observed_kept(&new, &filled));
        assert_close(&format!("{name}, new rows"), &thinned(&new, &filled), &flat(&case["newRows"]), 1e-10, 0.0);
    }

    // The values where it stops, and what is said of them.
    let case = &expect["stopped"];
    let (fitted, filled) = PcaImputer::fit(&x, &options(&serde_json::json!({ "numComponents": case["numComponents"], "maxIterations": case["maxIterations"] }))).unwrap();
    assert_close("stopped", &thinned(&x, &filled), &flat(&case["filled"]), 1e-10, 0.0);
    let change = case["lastRelativeChange"].as_f64().unwrap();
    assert!((fitted.report.last_relative_change - change).abs() < 1e-6 * change);
    let said = fitted.not_converged("Pipeline step 1", "cross-validation fold 2 of 5").unwrap();
    let start = format!("The MissingX=\"em\" imputation of {NAME} (8 components, Pipeline step 1) in cross-validation fold 2 of 5 did not converge: it stopped at MaxIterations=40 with a last relative update of 6.27e-05 (Tolerance 1e-08).");
    assert!(said.starts_with(&start) && said.ends_with("(patworks:missing:NotConverged)"), "{said}");
}

#[test]
fn what_it_cannot_fill() {
    let reference = load("impute_reference.json");
    let full = matrix(&reference["small"]["full"]);
    // Inf is no gap, in the fit and in a new row, which the error names.
    let mut infinite = full.clone();
    infinite.row_mut(4)[2] = f64::INFINITY;
    let error = PcaImputer::fit(&infinite, &components(2)).unwrap_err();
    assert_eq!((error.id, error.row), ("patworks:preprocessing:InvalidMissingData", Some(4)));
    let (fitted, _) = PcaImputer::fit(&full, &components(2)).unwrap();
    assert_eq!(fitted.transform(&infinite).unwrap_err().row, Some(4));
    // Complete rows: as many components as there are, not one more.
    assert!(PcaImputer::fit(&full, &components(9)).is_ok());
    let error = PcaImputer::fit(&full, &components(10)).unwrap_err();
    assert_eq!(error.id, "patworks:decomposition:TooManyComponents");
    assert!(error.message.contains("at most min(samples, variables) = 9 components"), "{}", error.message);
    let one = full.select_rows(&[0]);
    assert_eq!(PcaImputer::fit(&one, &components(1)).unwrap_err().id, "patworks:decomposition:TooFewSamples");
    // One variable does not determine two scores: the minimum-norm estimate, and the row is named.
    let mut query = full.select_rows(&[0, 1, 2]);
    query.row_mut(1)[1..].fill(f64::NAN);
    query.row_mut(2)[3] = f64::NAN;
    let (filled, ill) = fitted.transform(&query).unwrap();
    assert_eq!(ill, [1]);
    assert!(filled.is_finite() && observed_kept(&query, &filled));
}

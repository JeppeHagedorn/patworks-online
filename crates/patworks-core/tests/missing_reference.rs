//! Missing values in PLS and PLS-DA (`crate::em`, `crate::pls_missing`),
//! and the steps that must not hide or leak them.
//!
//! Against an independent NumPy reference (tests/fixtures/missing_reference.json,
//! written by tools/make_missing_reference.py: NIPALS with deflation, TSR from
//! its normal equations), against the numbers and assertions of PATworks'
//! own tests (missing_patworks.json, tools/extract_missing_fixtures.py), and
//! by properties that hold bit for bit.

use patworks_core::class_metrics::Labels;
use patworks_core::cv::{cross_validate, CvModel};
use patworks_core::em::EmOptions;
use patworks_core::json::Value;
use patworks_core::missing::{direct_covariance_factor, missing_scores, MissingMethod};
use patworks_core::pca_model::{ComponentCount, PcaModel, PcaOptions};
use patworks_core::pls_algorithms::{fit_pls, PlsAlgorithm};
use patworks_core::pls_missing::{Gapped, MissingOptions};
use patworks_core::plsda::Plsda;
use patworks_core::supervised_pipeline::{cross_validate_chain_grouped, Chain};
use patworks_core::{Mat, Mlr, Pcr, Pls, Pls2, Pls2Options, RegressionOptions};

const ALGORITHMS: [PlsAlgorithm; 4] = [
    PlsAlgorithm::Ikpls1,
    PlsAlgorithm::Ikpls2,
    PlsAlgorithm::Simpls,
    PlsAlgorithm::Dspls,
];
const TSR: Option<MissingMethod> = Some(MissingMethod::Tsr);
const PMP: Option<MissingMethod> = Some(MissingMethod::Pmp);

// ------------------------------------------------------------------ helpers

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get_ci(key).unwrap_or_else(|| panic!("missing {key}"))
}

/// Numbers in row order, null as NaN.
fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Array(items) => items.iter().flat_map(numbers).collect(),
        Value::Null => vec![f64::NAN],
        other => vec![other.as_f64().expect("a number")],
    }
}

fn number(v: &Value) -> f64 {
    v.as_f64().expect("a number")
}

fn whole(v: &Value) -> usize {
    number(v) as usize
}

fn matrix(v: &Value) -> Mat {
    let rows = v.as_array().expect("rows").len();
    let data = numbers(v);
    Mat::new(rows, data.len() / rows, data).unwrap()
}

fn pairs(v: &Value) -> Vec<(usize, usize)> {
    numbers(v).chunks(2).map(|c| (c[0] as usize, c[1] as usize)).collect()
}

fn with_gaps(x: &Mat, gaps: &[(usize, usize)]) -> Mat {
    let mut out = x.clone();
    for &(i, j) in gaps {
        out.data[i * x.cols + j] = f64::NAN;
    }
    out
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|v| v.to_bits()).collect()
}

/// Largest absolute difference.
fn worst(a: &[f64], b: &[f64]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0, |m, d| if d.is_nan() { d } else { m.max(d) })
}

/// The same relative to the largest expected value.
fn relative(a: &[f64], b: &[f64]) -> f64 {
    worst(a, b) / b.iter().fold(f64::MIN_POSITIVE, |m, v| m.max(v.abs()))
}

fn rmse(a: &[f64], b: &[f64]) -> f64 {
    (a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum::<f64>() / a.len() as f64).sqrt()
}

fn column(y: &[f64]) -> Mat {
    Mat::new(y.len(), 1, y.to_vec()).unwrap()
}

fn picked(v: &[f64], rows: &[usize]) -> Vec<f64> {
    rows.iter().map(|&i| v[i]).collect()
}

fn em(max_iterations: usize, tolerance: f64) -> MissingOptions {
    MissingOptions {
        em: true,
        iteration: EmOptions { max_iterations, tolerance },
        store_covariance: false,
    }
}

fn stored() -> MissingOptions {
    MissingOptions { store_covariance: true, ..MissingOptions::default() }
}

fn fit_one(x: &Mat, y: &[f64], a: usize, options: &MissingOptions) -> Gapped<Pls> {
    Gapped::<Pls>::fit(x, y, a, false, PlsAlgorithm::Ikpls1, options).unwrap()
}

struct Beer {
    x: Mat,
    y: Vec<f64>,
    test: Mat,
    axis: Vec<f64>,
}

fn beer() -> Beer {
    let path = format!("{}/../../web/data/beer.json", env!("CARGO_MANIFEST_DIR"));
    let v = Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let c = get(&v, "calibration");
    Beer {
        x: matrix(get(c, "X")),
        y: numbers(get(c, "y")),
        test: matrix(get(get(&v, "test"), "X")),
        axis: numbers(get(&v, "axis")),
    }
}

/// `mod(7i + j, 19) == 0` with 1-based i and j.
fn lesson_gaps(x: &Mat) -> Mat {
    let gaps: Vec<(usize, usize)> = (0..x.rows)
        .flat_map(|i| (0..x.cols).map(move |j| (i, j)))
        .filter(|(i, j)| (7 * (i + 1) + j + 1) % 19 == 0)
        .collect();
    with_gaps(x, &gaps)
}

/// Columns 600:10:1320 of the beer spectra.
fn beer_grid(b: &Beer) -> Mat {
    let kept: Vec<usize> = (0..b.axis.len())
        .filter(|&j| b.axis[j] >= 600.0 && b.axis[j] <= 1320.0 && b.axis[j] % 10.0 == 0.0)
        .collect();
    let data = (0..b.x.rows).flat_map(|i| kept.iter().map(move |&j| (i, j))).map(|(i, j)| b.x.get(i, j));
    Mat::new(b.x.rows, kept.len(), data.collect()).unwrap()
}

fn split(rows: usize, held_out: impl Fn(usize) -> bool) -> (Vec<usize>, Vec<usize>) {
    (0..rows).partition(|&i| !held_out(i))
}

fn median(v: &[f64]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(f64::total_cmp);
    (s[(s.len() - 1) / 2] + s[s.len() / 2]) / 2.0
}

struct Synthetic {
    x: Mat,
    y: Mat,
    new: Mat,
}

fn synthetic(f: &Value, name: &str) -> Synthetic {
    let s = get(get(f, "synthetic"), name);
    Synthetic {
        x: matrix(get(s, "X")),
        y: matrix(get(s, "Y")),
        new: matrix(get(s, "Xnew")),
    }
}

/// The calibration spectra, responses and new spectra of a reference case.
fn case_data(f: &Value, b: &Beer, key: &str) -> Synthetic {
    if let Some(name) = key.strip_prefix("synthetic:") {
        return synthetic(f, name);
    }
    let mut new = b.test.clone();
    if key == "beer:band" {
        let gaps = |rows: std::ops::Range<usize>, cols: std::ops::Range<usize>| -> Vec<(usize, usize)> {
            rows.flat_map(|i| cols.clone().map(move |j| (i, j))).collect()
        };
        return Synthetic {
            x: with_gaps(&b.x, &gaps(1..6, 199..230)),
            y: column(&b.y),
            new: with_gaps(&new, &gaps(0..3, 99..140)),
        };
    }
    let x = lesson_gaps(&b.x);
    if let Some(k) = key.strip_prefix("beer:fold") {
        let k: usize = k.parse().unwrap();
        let (train, test) = split(40, |i| i % 5 == k);
        return Synthetic {
            x: x.select_rows(&train),
            y: column(&picked(&b.y, &train)),
            new: x.select_rows(&test),
        };
    }
    for i in (0..new.rows).step_by(2) {
        for j in (0..new.cols).step_by(17) {
            new.row_mut(i)[j] = f64::NAN;
        }
    }
    let y = if key == "beer:classes" {
        let m = median(&b.y);
        let coded = b.y.iter().flat_map(|v| if *v > m { [0.0, 1.0] } else { [1.0, 0.0] });
        Mat::new(40, 2, coded.collect()).unwrap()
    } else {
        column(&b.y)
    };
    Synthetic { x, y, new }
}

// ------------------------------------------------------------------ against NumPy

#[test]
fn em_tsr_and_pmp_match_the_independent_numpy_reference() {
    let f = fixture("missing_reference.json");
    let b = beer();
    let mut largest = [0.0f64; 5];
    for case in get(&f, "cases").as_array().unwrap() {
        let name = get(case, "name").as_str().unwrap();
        let d = case_data(&f, &b, get(case, "data").as_str().unwrap());
        let a = whole(get(case, "components"));
        let scale = get(case, "scale").as_bool().unwrap();
        let every = whole(get(case, "every"));
        let tol = number(get(case, "tol"));
        let options = em(whole(get(case, "maxIterations")), number(get(case, "tolerance")));
        let many = Gapped::<Pls2>::fit(
            &d.x,
            &d.y,
            &Pls2Options { num_components: a, scale, ..Pls2Options::default() },
            &options,
        )
        .unwrap();
        let mut check = |slot: usize, what: &str, actual: &[f64], expected: &Value| {
            let r = relative(actual, &numbers(expected));
            assert!(r <= tol, "{name} {what}: {r:e}");
            largest[slot] = largest[slot].max(r);
        };
        // Every p-th of the q x p coefficients, as stored.
        let thinned = |coef: &[f64]| -> Vec<f64> {
            coef.chunks(d.x.cols).flat_map(|row| row.iter().step_by(every).copied()).collect()
        };
        // The report of the imputation, for PLS2 and, with one response, PLS1
        // with each algorithm.
        let mut check_report = |what: &str, r: &patworks_core::em::Imputation| {
            assert_eq!(r.num_iterations, whole(get(case, "iterations")), "{name} {what}");
            assert_eq!(r.converged(), get(case, "converged").as_bool().unwrap(), "{name} {what}");
            assert_eq!(r.num_missing(), whole(get(case, "numMissing")));
            let entries: Vec<_> = r.missing_entries.iter().step_by(every).copied().collect();
            assert_eq!(entries, pairs(get(case, "entries")), "{name} {what}: column-major order");
            let imputed: Vec<f64> = r.imputed_values.iter().step_by(every).copied().collect();
            check(0, what, &imputed, get(case, "imputed"));
            check(0, what, &[r.max_abs_imputed()], get(case, "maxAbsImputed"));
            check(0, what, &[r.max_abs_observed], get(case, "maxAbsObserved"));
            assert_eq!(r.missing_fraction, r.num_missing() as f64 / d.x.data.len() as f64);
            if r.converged() {
                // A difference of nearly equal values: rounding of the values
                // (1e-15) is a large part of a change of 1e-13.
                let change = number(get(case, "lastRelativeChange"));
                assert!((r.last_relative_change - change).abs() <= 1e-14 + 1e-4 * change, "{name} {what}");
                assert!(r.last_relative_change <= options.iteration.tolerance);
            } else {
                assert!(r.last_relative_change > options.iteration.tolerance);
            }
        };
        check_report("pls2", many.imputation.as_ref().unwrap());
        let mut one = Vec::new();
        if d.y.cols == 1 {
            for algorithm in ALGORITHMS {
                let m = Gapped::<Pls>::fit(&d.x, &d.y.data, a, scale, algorithm, &options).unwrap();
                check_report(algorithm.name(), m.imputation.as_ref().unwrap());
                one.push(m);
            }
        }
        check(1, "coefficients", &thinned(&many.model.coef.data), get(case, "coef"));
        for (slot, key, method) in [(2, "tsr", TSR), (3, "pmp", PMP)] {
            let e = get(case, key);
            let p = many.predict(&d.new, method).unwrap();
            check(slot, key, &p.value.data, get(e, "predictions"));
            assert!(p.ill_conditioned.is_empty());
        }
        for m in &one {
            check(1, "coefficients", &thinned(&m.model.coef), get(case, "coef"));
            for (slot, key, method) in [(2, "tsr", TSR), (3, "pmp", PMP)] {
                let e = get(case, key);
                check(slot, key, &m.predict(&d.new, method).unwrap().value, get(e, "predictions"));
            }
        }
        if let Some(m) = one.first() {
            for (key, method) in [("tsr", TSR), ("pmp", PMP)] {
                let t = m.transform(&d.new, method).unwrap();
                check(4, key, &t.value.data, get(get(case, key), "scores"));
            }
            // The one-response and the q-response model agree.
            assert!(relative(&m.predict(&d.new, None).unwrap().value, &many.predict(&d.new, None).unwrap().value.data) <= tol);
        }
    }
    println!(
        "largest relative differences: imputed {:.1e}, coefficients {:.1e}, TSR {:.1e}, PMP {:.1e}, scores {:.1e}",
        largest[0], largest[1], largest[2], largest[3], largest[4]
    );
}

// ------------------------------------------------------------------ PATworks' own numbers

#[test]
fn the_missing_bands_lesson_gives_patworks_printed_errors() {
    let f = fixture("missing_patworks.json");
    let l = get(&f, "lessons");
    let b = beer();
    let x = beer_grid(&b);
    assert_eq!(x.cols, 73);
    let (train, test) = split(40, |i| (i + 1) % 4 == 0);
    let y = picked(&b.y, &test);
    let model = fit_one(&x.select_rows(&train), &picked(&b.y, &train), whole(get(l, "components")), &stored());
    let known = x.select_rows(&test);
    let complete = rmse(&model.predict(&known, None).unwrap().value, &y);
    let tol = number(get(l, "absTol"));
    assert!((complete - number(get(l, "complete"))).abs() <= tol);
    for (k, hidden) in get(l, "hidden").as_array().unwrap().iter().enumerate() {
        let hidden = numbers(hidden);
        let gaps: Vec<_> = (0..known.rows).flat_map(|i| hidden.iter().map(move |j| (i, *j as usize))).collect();
        let query = with_gaps(&known, &gaps);
        for (key, ratio, method) in [("tsr", "tsrRatio", TSR), ("pmp", "pmpRatio", PMP)] {
            let error = rmse(&model.predict(&query, method).unwrap().value, &y);
            assert!((error - numbers(get(l, key))[k]).abs() <= tol, "{key} {k}: {error}");
            assert!((error / complete - numbers(get(l, ratio))[k]).abs() <= number(get(l, "ratioTol")));
        }
    }
}

#[test]
fn the_imputation_lesson_gives_patworks_printed_rmsecv() {
    let f = fixture("missing_patworks.json");
    let l = get(get(&f, "lessons"), "rmsecv");
    let tol = number(get(get(&f, "lessons"), "absTol"));
    let b = beer();
    let x = beer_grid(&b);
    let gapped = lesson_gaps(&x);
    let mut out = [vec![0.0; 40], vec![0.0; 40], vec![0.0; 40], vec![0.0; 40]];
    for k in 0..5 {
        let (train, test) = split(40, |i| i % 5 == k);
        let (xt, yt) = (gapped.select_rows(&train), picked(&b.y, &train));
        let imputer = Chain::from_json(&Value::parse(r#"[{"step":"FittedImputer"}]"#).unwrap()).unwrap();
        let (_, mean_fill) = imputer.fit_transform(&xt, &yt, None).unwrap();
        let pca = PcaModel::fit(
            &xt,
            &PcaOptions { num_components: ComponentCount::Count(3), missing_em: true, ..PcaOptions::default() },
        )
        .unwrap();
        let mut pca_fill = xt.clone();
        for (&(i, j), v) in pca.missing_entries.iter().zip(&pca.imputed_values) {
            pca_fill.row_mut(i)[j] = *v;
        }
        let (new, whole_new) = (gapped.select_rows(&test), x.select_rows(&test));
        let predictions = [
            fit_one(&mean_fill, &yt, 3, &stored()).predict(&new, TSR).unwrap().value,
            fit_one(&pca_fill, &yt, 3, &stored()).predict(&new, TSR).unwrap().value,
            fit_one(&x.select_rows(&train), &yt, 3, &MissingOptions::default()).predict(&whole_new, None).unwrap().value,
            fit_one(&xt, &yt, 3, &em(500, 1e-8)).predict(&new, None).unwrap().value,
        ];
        for (o, p) in out.iter_mut().zip(&predictions) {
            for (&i, v) in test.iter().zip(p) {
                o[i] = *v;
            }
        }
    }
    for (o, key) in out.iter().zip(["meanFill", "pcaFill", "complete"]) {
        let error = rmse(o, &b.y);
        assert!((error - number(get(l, key))).abs() <= tol, "{key}: {error}");
    }
    // PATworks prints no number for the PLS's own imputation; this one is the
    // NumPy value of the design study (0.93292).
    assert!((rmse(&out[3], &b.y) - 0.93292).abs() <= tol);
}

#[test]
fn patworks_gapped_spectra_stop_at_two_iterations_and_converge() {
    let f = fixture("missing_patworks.json");
    let g = get(&f, "gappedData");
    let x = matrix(get(g, "X"));
    let y = numbers(get(g, "y"));
    let gaps = pairs(get(g, "gaps"));
    let gapped = with_gaps(&x, &gaps);
    let a = whole(get(g, "components"));
    let stopped = fit_one(&gapped, &y, a, &em(whole(get(g, "stopsAt")), 1e-8));
    let r = stopped.imputation.as_ref().unwrap();
    assert!(!r.converged() && r.num_iterations == 2 && r.num_missing() == gaps.len());
    assert_eq!(r.termination_reason, "maximum-iterations");
    assert_eq!(stopped.warnings.len(), 1);
    let done = fit_one(&gapped, &y, a, &em(whole(get(g, "convergesWithin")), 1e-8));
    let r = done.imputation.as_ref().unwrap();
    assert!(r.converged() && r.termination_reason == "relative-change" && done.warnings.is_empty());
    // The completed spectra: the observed values, and the imputed ones in the gaps.
    let mut filled = gapped.clone();
    for (&(i, j), v) in r.missing_entries.iter().zip(&r.imputed_values) {
        assert!(gapped.get(i, j).is_nan());
        filled.row_mut(i)[j] = *v;
    }
    assert_eq!(bits(&done.completed.as_ref().unwrap().data), bits(&filled.data));
    // The model is the plain model of the completed spectra.
    assert_eq!(bits(&Pls::fit(&filled, &y, a, false).unwrap().coef), bits(&done.model.coef));
}

#[test]
fn a_training_only_fill_equals_the_folds_by_hand() {
    // MissingDataExpansionTest, and the same through the chain in Rust.
    let f = fixture("missing_patworks.json");
    let c = get(&f, "trainingFill");
    let x = with_gaps(&matrix(get(c, "X")), &pairs(get(c, "gaps")));
    let y = numbers(get(c, "y"));
    let folds: Vec<usize> = numbers(get(c, "folds")).iter().map(|v| *v as usize).collect();
    let chain = Chain::from_json(&Value::parse(r#"[{"step":"FittedImputer"}]"#).unwrap()).unwrap();
    let cv = cross_validate_chain_grouped(&x, &y, None, None, &chain, &folds, &CvModel::Pls { scale: false }, 1).unwrap();
    let mut expected = vec![0.0; 12];
    for k in 0..3 {
        let (train, test) = split(12, |i| folds[i] == k);
        let mean: Vec<f64> = (0..2)
            .map(|j| {
                let seen: Vec<f64> = train.iter().map(|&i| x.get(i, j)).filter(|v| !v.is_nan()).collect();
                seen.iter().sum::<f64>() / seen.len() as f64
            })
            .collect();
        let fill = |rows: &[usize]| {
            let mut z = x.select_rows(rows);
            for (q, v) in z.data.iter_mut().enumerate() {
                if v.is_nan() {
                    *v = mean[q % 2];
                }
            }
            z
        };
        let p = Pls::fit(&fill(&train), &picked(&y, &train), 1, false).unwrap().predict(&fill(&test)).unwrap();
        test.iter().zip(p).for_each(|(&i, v)| expected[i] = v);
    }
    assert!(worst(cv.out_of_fold_predictions.row(0), &expected) <= number(get(c, "tol")));
}

// ------------------------------------------------------------------ properties of PATworks' tests

fn assert_same_pls(a: &Pls, b: &Pls, what: &str) {
    for (x, y) in [
        (&a.x_mean, &b.x_mean),
        (&a.x_std, &b.x_std),
        (&a.x_scores.data, &b.x_scores.data),
        (&a.x_weights.data, &b.x_weights.data),
        (&a.x_loadings.data, &b.x_loadings.data),
        (&a.x_rotations.data, &b.x_rotations.data),
        (&a.y_loadings, &b.y_loadings),
        (&a.component_coefficients.data, &b.component_coefficients.data),
        (&a.coef, &b.coef),
        (&a.explained_x_variance_ratio, &b.explained_x_variance_ratio),
        (&a.explained_y_variance_ratio, &b.explained_y_variance_ratio),
    ] {
        assert_eq!(bits(x), bits(y), "{what}");
    }
    assert_eq!(a.intercept.to_bits(), b.intercept.to_bits(), "{what}");
    assert_eq!(a.max_stable_components, b.max_stable_components, "{what}");
}

#[test]
fn without_gaps_every_option_gives_the_plain_model_bit_for_bit() {
    let b = beer();
    for scale in [false, true] {
        for algorithm in ALGORITHMS {
            let plain = fit_pls(&b.x, &b.y, 5, scale, algorithm).unwrap();
            for options in [MissingOptions::default(), stored(), em(500, 1e-8)] {
                let m = Gapped::<Pls>::fit(&b.x, &b.y, 5, scale, algorithm, &options).unwrap();
                assert_same_pls(&m.model, &plain, &format!("{algorithm:?} {scale} {options:?}"));
                for method in [None, Some(MissingMethod::Error), TSR, PMP] {
                    let p = m.predict(&b.test, method).unwrap();
                    assert_eq!(bits(&p.value), bits(&plain.predict(&b.test).unwrap()));
                    let t = m.transform(&b.test, method).unwrap();
                    assert_eq!(bits(&t.value.data), bits(&plain.transform(&b.test).unwrap().data));
                    let all = m.predict_all_components(&b.test, method).unwrap();
                    assert_eq!(bits(&all.value.data), bits(&plain.predict_all_components(&b.test).unwrap().data));
                }
                match (&m.imputation, options.em) {
                    (None, false) => {}
                    (Some(r), true) => {
                        assert!(r.converged() && r.termination_reason == "complete-data");
                        assert_eq!((r.num_iterations, r.num_missing()), (0, 0));
                        assert_eq!([r.last_relative_change, r.max_abs_imputed(), r.max_abs_observed, r.missing_fraction], [0.0; 4]);
                    }
                    other => panic!("{other:?}"),
                }
            }
        }
        let o = Pls2Options { num_components: 4, scale, ..Pls2Options::default() };
        let y = Mat::new(40, 2, b.y.iter().flat_map(|v| [*v, v * v]).collect()).unwrap();
        let plain = Pls2::fit(&b.x, &y, &o).unwrap();
        let m = Gapped::<Pls2>::fit(&b.x, &y, &o, &em(500, 1e-8)).unwrap();
        assert_eq!(bits(&m.model.coef.data), bits(&plain.coef.data));
        assert_eq!(bits(&m.predict(&b.test, TSR).unwrap().value.data), bits(&plain.predict(&b.test).unwrap().data));
        let labels = classes_of(&b.y);
        let plain = Plsda::fit(&b.x, &labels, &o).unwrap();
        let m = Gapped::<Plsda>::fit(&b.x, &labels, &o, &em(500, 1e-8)).unwrap();
        assert_eq!(bits(&m.model.centroids.data), bits(&plain.centroids.data));
        for method in [None, TSR, PMP] {
            assert_eq!(bits(&m.predict_proba(&b.test, method).unwrap().value.data), bits(&plain.predict_proba(&b.test).unwrap().data));
            assert_eq!(bits(&m.decision_function(&b.test, method).unwrap().value.data), bits(&plain.decision_function(&b.test).unwrap().data));
            assert_eq!(m.predict_indices(&b.test, method).unwrap().value, plain.predict_indices(&b.test).unwrap());
        }
    }
}

fn classes_of(y: &[f64]) -> Labels {
    let name = |v: &f64| if *v < 9.0 { "light" } else if *v < 13.0 { "medium" } else { "strong" };
    Labels::Text(y.iter().map(|v| name(v).to_string()).collect())
}

#[test]
fn complete_rows_keep_their_bits_beside_rows_with_gaps() {
    let b = beer();
    let gapped = lesson_gaps(&b.x);
    let mut mixed = b.test.clone();
    let holed = [0usize, 3, 4, 11];
    for (k, &i) in holed.iter().enumerate() {
        for j in (k..926).step_by(9 + k) {
            mixed.row_mut(i)[j] = f64::NAN;
        }
    }
    let complete: Vec<usize> = (0..20).filter(|i| !holed.contains(i)).collect();
    let labels = classes_of(&b.y);
    let o = Pls2Options { num_components: 4, ..Pls2Options::default() };
    let one = fit_one(&gapped, &b.y, 4, &em(500, 1e-8));
    let many = Gapped::<Pls2>::fit(&gapped, &column(&b.y), &o, &em(500, 1e-8)).unwrap();
    let classes = Gapped::<Plsda>::fit(&gapped, &labels, &o, &em(500, 1e-8)).unwrap();
    for method in [None, TSR, PMP] {
        let of = |v: &[f64]| bits(&picked(v, &complete));
        assert_eq!(of(&one.predict(&mixed, method).unwrap().value), of(&one.model.predict(&b.test).unwrap()));
        assert_eq!(of(&many.predict(&mixed, method).unwrap().value.data), of(&many.model.predict(&b.test).unwrap().data));
        let rows = |m: &Mat| bits(&m.select_rows(&complete).data);
        assert_eq!(rows(&one.transform(&mixed, method).unwrap().value), rows(&one.model.transform(&b.test).unwrap()));
        assert_eq!(rows(&classes.predict_proba(&mixed, method).unwrap().value), rows(&classes.model.predict_proba(&b.test).unwrap()));
        let (all, plain) = (one.predict_all_components(&mixed, method).unwrap().value, one.model.predict_all_components(&b.test).unwrap());
        let curves = many.predict_all_components(&mixed, method).unwrap().value;
        for a in 0..4 {
            assert_eq!(of(all.row(a)), of(plain.row(a)));
            // Each count is the model of that count, for rows with gaps too.
            let small = Pls2Options { num_components: a + 1, ..o.clone() };
            let refit = Gapped::<Pls2>::fit(one.completed.as_ref().unwrap(), &column(&b.y), &small, &stored()).unwrap();
            let p = refit.predict(&mixed, method.or(TSR)).unwrap().value;
            assert!(relative(all.row(a), &p.data) <= 1e-12 && relative(&curves[a].data, &p.data) <= 1e-12);
        }
        assert_eq!(bits(all.row(3)), bits(&one.predict(&mixed, method).unwrap().value));
    }
    // A row's estimate does not depend on the rows beside it.
    let p = one.predict(&mixed, None).unwrap().value;
    for &i in &holed {
        assert_eq!(one.predict(&mixed.select_rows(&[i]), None).unwrap().value[0].to_bits(), p[i].to_bits());
    }
    // Q over the observed variables, in the units of the spectra.
    let d = one.diagnostics(&mixed, None).unwrap();
    for i in 0..20 {
        let q: f64 = (0..926)
            .filter(|&j| !mixed.get(i, j).is_nan())
            .map(|j| (mixed.get(i, j) - d.reconstruction.get(i, j)).powi(2))
            .sum();
        assert!((d.q_residuals[i] - q).abs() <= 1e-12 * q);
        assert_eq!(d.residuals.row(i).iter().any(|v| v.is_nan()), holed.contains(&i));
    }
}

#[test]
fn exact_low_rank_spectra_are_recovered() {
    let f = fixture("missing_reference.json");
    let u = fixture("missing_patworks.json");
    let p = get(&u, "properties");
    let s = synthetic(&f, "exact");
    let x = matrix(get(get(get(&f, "synthetic"), "exact"), "complete"));
    let y = &s.y.data;
    let new = x.select_rows(&[0, 7, 9, 16, 21, 28]);
    let gapped_new = with_gaps(&new, &pairs(get(p, "newGaps")));
    let truth = Pls::fit(&x, y, 3, false).unwrap();
    let expected = truth.predict(&new).unwrap();
    // A model of complete spectra: scores and predictions of rows with gaps.
    let model = fit_one(&x, y, 3, &stored());
    let tol = number(get(p, "scoresTol"));
    for method in [TSR, PMP] {
        assert!(worst(&model.transform(&gapped_new, method).unwrap().value.data, &truth.transform(&new).unwrap().data) <= tol);
        assert!(worst(&model.predict(&gapped_new, method).unwrap().value, &expected) <= tol);
        assert!(worst(model.predict_all_components(&gapped_new, method).unwrap().value.row(2), &expected) <= tol);
    }
    // A model that imputed its own spectra.
    for algorithm in ALGORITHMS {
        let m = Gapped::<Pls>::fit(&s.x, y, 3, false, algorithm, &em(20000, 1e-13)).unwrap();
        let r = m.imputation.as_ref().unwrap();
        let hidden: Vec<f64> = r.missing_entries.iter().map(|&(i, j)| x.get(i, j)).collect();
        assert!(worst(&r.imputed_values, &hidden) <= number(get(p, "imputedTol")));
        let tol = number(get(p, "predictionsTol"));
        assert!(worst(&m.predict(&new, None).unwrap().value, &expected) <= tol);
        assert!(worst(&m.predict(&gapped_new, None).unwrap().value, &expected) <= tol);
        assert_eq!(m.predict(&gapped_new, None).unwrap(), m.predict(&gapped_new, TSR).unwrap());
    }
}

#[test]
fn the_order_of_the_calibration_rows_does_not_matter() {
    let f = fixture("missing_reference.json");
    let s = synthetic(&f, "noisy");
    let order: Vec<usize> = (0..30).map(|i| (i * 11 + 4) % 30).collect();
    let a = fit_one(&s.x, &s.y.data, 3, &em(500, 1e-8));
    let b = fit_one(&s.x.select_rows(&order), &picked(&s.y.data, &order), 3, &em(500, 1e-8));
    let (ra, rb) = (a.imputation.as_ref().unwrap(), b.imputation.as_ref().unwrap());
    assert_eq!(ra.num_iterations, rb.num_iterations);
    assert!(relative(&a.model.coef, &b.model.coef) <= 1e-12);
    for (&(i, j), v) in rb.missing_entries.iter().zip(&rb.imputed_values) {
        let k = ra.missing_entries.iter().position(|e| *e == (order[i], j)).unwrap();
        assert!((ra.imputed_values[k] - v).abs() <= 1e-11);
    }
}

#[test]
fn both_covariance_factors_reproduce_the_covariance_and_the_scores() {
    let f = fixture("missing_reference.json");
    let u = fixture("missing_patworks.json");
    let tol = number(get(get(&u, "properties"), "covarianceTol"));
    let b = beer();
    let s = synthetic(&f, "scaled3");
    let labels: Vec<(Mat, Vec<f64>, Mat, bool, usize)> = vec![
        (s.x.clone(), s.y.data.clone(), s.new.clone(), true, 3),
        (lesson_gaps(&b.x), b.y.clone(), lesson_gaps(&b.test), false, 4),
    ];
    for (x, y, new, scale, a) in labels {
        let m = Gapped::<Pls>::fit(&x, &y, a, scale, PlsAlgorithm::Ikpls1, &em(500, 1e-8)).unwrap();
        let (n, p) = (x.rows, x.cols);
        let z = m.completed.as_ref().unwrap();
        let scaled = |rows: &Mat| {
            let mut out = rows.clone();
            for (k, v) in out.data.iter_mut().enumerate() {
                *v = (*v - m.model.x_mean[k % p]) / m.model.x_std[k % p];
            }
            out
        };
        let zs = scaled(z);
        let (svd, direct) = (m.covariance_factor().unwrap(), direct_covariance_factor(&zs));
        assert_eq!((svd.rows, svd.cols), (p, (n - 1).min(p)));
        assert_eq!((direct.rows, direct.cols), (p, n));
        for i in (0..p).step_by(p / 12) {
            for j in (0..p).step_by(p / 12) {
                let covariance: f64 = (0..n).map(|r| zs.get(r, i) * zs.get(r, j)).sum::<f64>() / (n - 1) as f64;
                for factor in [&svd, &direct] {
                    let ff: f64 = factor.row(i).iter().zip(factor.row(j)).map(|(a, b)| a * b).sum();
                    assert!((ff - covariance).abs() <= tol);
                }
            }
        }
        let holed: Vec<usize> = (0..new.rows).filter(|&i| new.row(i).iter().any(|v| v.is_nan())).collect();
        let rows = scaled(&new.select_rows(&holed));
        let (reference, ill) = missing_scores(&rows, MissingMethod::Tsr, &m.model.x_loadings, &m.model.x_rotations, Some(&svd)).unwrap();
        let t = m.transform(&new, TSR).unwrap();
        assert!(!ill && t.ill_conditioned.is_empty());
        assert!(relative(&t.value.select_rows(&holed).data, &reference.data) <= 1e-12);
    }
    assert!(fit_one(&b.x, &b.y, 2, &MissingOptions::default()).covariance_factor().is_none());
}

#[test]
fn plsda_imputes_with_the_class_indicators() {
    let b = beer();
    let gapped = lesson_gaps(&b.x);
    let labels = classes_of(&b.y);
    let o = Pls2Options { num_components: 3, ..Pls2Options::default() };
    let m = Gapped::<Plsda>::fit(&gapped, &labels, &o, &em(500, 1e-8)).unwrap();
    // The same imputation as a PLS on the indicators, and the centroids of
    // the completed spectra.
    let Labels::Text(names) = &labels else { unreachable!() };
    let coded = names.iter().flat_map(|n| ["light", "medium", "strong"].map(|c| f64::from(n == c)));
    let pls = Gapped::<Pls2>::fit(&gapped, &Mat::new(40, 3, coded.collect()).unwrap(), &o, &em(500, 1e-8)).unwrap();
    assert_eq!(m.imputation, pls.imputation);
    let again = Plsda::fit(m.completed.as_ref().unwrap(), &labels, &o).unwrap();
    assert_eq!(bits(&m.model.centroids.data), bits(&again.centroids.data));
    // Without "em" a PLS-DA refuses gaps unless a method is given.
    let plain = Gapped::<Plsda>::fit(&b.x, &labels, &o, &MissingOptions::default()).unwrap();
    let new = lesson_gaps(&b.test);
    assert_eq!(plain.predict_indices(&new, None).unwrap_err().id, "MATLAB:validators:mustBeFinite");
    assert_eq!(plain.predict_indices(&new, TSR).unwrap_err().id, "patworks:missing:CovarianceNotStored");
    assert_eq!(plain.predict_indices(&new, PMP).unwrap().value.len(), 20);
    assert_eq!(m.predict_proba(&new, None).unwrap(), m.predict_proba(&new, TSR).unwrap());
    assert_eq!(m.model.predict_class_path(&new).unwrap_err().id, "MATLAB:validators:mustBeFinite");
}

// ------------------------------------------------------------------ errors and warnings

#[test]
fn errors_come_in_patworks_order_and_name_the_row() {
    let f = fixture("missing_reference.json");
    let u = fixture("missing_patworks.json");
    let props = get(&u, "properties");
    let s = synthetic(&f, "noisy");
    let (x, y) = (&s.x, &s.y.data);
    let fail = |x: &Mat, y: &[f64], a: usize, o: &MissingOptions| Gapped::<Pls>::fit(x, y, a, false, PlsAlgorithm::Ikpls1, o).unwrap_err();
    let on = em(500, 1e-8);
    let column_gone = with_gaps(x, &(0..30).map(|i| (i, whole(get(props, "emptyColumn")))).collect::<Vec<_>>());
    let row = whole(get(props, "emptyRow"));
    let row_gone = with_gaps(x, &(0..12).map(|j| (row, j)).collect::<Vec<_>>());
    let both = with_gaps(&column_gone, &(0..12).map(|j| (row, j)).collect::<Vec<_>>());
    assert_eq!(fail(&column_gone, y, 2, &on).id, "patworks:missing:AllSamplesMissing");
    for x in [&row_gone, &both] {
        let e = fail(x, y, 2, &on);
        assert_eq!((e.id, e.row), ("patworks:missing:AllVariablesMissing", Some(row)));
    }
    // PLS checks the count before it looks for empty rows and columns.
    assert_eq!(fail(x, y, 12, &on).id, "patworks:missing:TooManyComponents");
    assert_eq!(fail(&both, y, 12, &on).id, "patworks:missing:TooManyComponents");
    assert_eq!(fail(x, y, 13, &on).id, "patworks:regression:TooManyComponents");
    assert_eq!(fail(x, &y[1..], 2, &on).id, "patworks:regression:ResponseSize");
    let mut hole = y.clone();
    hole[3] = f64::NAN;
    assert_eq!(fail(x, &hole, 2, &on).id, "MATLAB:validators:mustBeFinite");
    assert_eq!(fail(x, y, 2, &MissingOptions::default()).id, "MATLAB:validators:mustBeFinite");
    let mut infinite = x.clone();
    infinite.row_mut(6)[2] = f64::INFINITY;
    let e = fail(&infinite, y, 12, &on);
    assert_eq!((e.id, e.row), ("MATLAB:validators:mustBeFinite", Some(6)));
    assert_eq!(fail(x, y, 2, &em(0, 1e-8)).id, "MATLAB:validators:mustBePositive");
    assert_eq!(fail(x, y, 2, &em(5, 0.0)).id, "MATLAB:validators:mustBePositive");

    // New rows.
    let m = fit_one(x, y, 3, &on);
    let complete = m.completed.as_ref().unwrap();
    let mut new = complete.select_rows(&[0, 1, 2, 3, 4]);
    new.row_mut(1)[4] = f64::NAN;
    new.row_mut(3).fill(f64::NAN);
    for method in [None, TSR, PMP] {
        let e = m.predict(&new, method).unwrap_err();
        assert_eq!((e.id, e.row), ("patworks:missing:AllVariablesMissing", Some(3)));
        assert!(e.message.starts_with("Row 4 has every variable missing"), "{}", e.message);
    }
    let e = m.transform(&new, Some(MissingMethod::Error)).unwrap_err();
    assert_eq!((e.id, e.row), ("MATLAB:validators:mustBeFinite", Some(1)));
    new.row_mut(2)[0] = f64::NEG_INFINITY;
    let e = m.predict(&new, TSR).unwrap_err();
    assert_eq!((e.id, e.row), ("MATLAB:validators:mustBeFinite", Some(2)));
    assert_eq!(m.predict(&Mat::zeros(2, 5), None).unwrap_err().id, "patworks:estimator:FeatureMismatch");
    // "tsr" needs the covariance only when a row really has gaps.
    let plain = fit_one(complete, y, 3, &MissingOptions::default());
    let holed = with_gaps(&complete.select_rows(&[0, 1]), &[(1, 4)]);
    assert_eq!(plain.predict(&holed, TSR).unwrap_err().id, "patworks:missing:CovarianceNotStored");
    assert!(plain.predict(complete, TSR).is_ok() && plain.predict(&holed, PMP).is_ok());
    // The same row numbers from a PCA, which used to count among the rows with gaps.
    let pca = PcaModel::fit(complete, &PcaOptions { num_components: ComponentCount::Count(2), ..PcaOptions::default() }).unwrap();
    new.row_mut(2)[0] = 1.0;
    let e = pca.transform(&new, PMP).unwrap_err();
    assert_eq!((e.row, e.message.starts_with("Row 4 ")), (Some(3), true));
}

#[test]
fn a_stopped_imputation_is_kept_and_described() {
    let f = fixture("missing_reference.json");
    let u = fixture("missing_patworks.json");
    let s = synthetic(&f, "stopped");
    let m = fit_one(&s.x, &s.y.data, 2, &em(500, 1e-8));
    let r = m.imputation.as_ref().unwrap();
    // The imputed values left the range of the data.
    assert!(!r.converged() && r.max_abs_imputed() > 3.0 * r.max_abs_observed);
    assert!(m.model.coef.iter().all(|v| v.is_finite()));
    let text = &m.warnings[0];
    for part in [
        "The MissingX=\"em\" imputation of patworks.regression.PLS (2 components) did not converge: it stopped at MaxIterations=500 ",
        "(Tolerance 1e-08). Largest imputed |value| 80.41; largest observed |value| of the variables with gaps 24.42.",
        "(patworks:missing:NotConverged)",
    ] {
        assert!(text.contains(part), "{part}\n{text}");
    }
    assert!(!text.contains(" in cross-validation") && !text.contains("raise MaxIterations"));
    let n = synthetic(&f, "noisy");
    let short = fit_one(&n.x, &n.y.data, 3, &em(2, 1e-8));
    let placed = short.not_converged("Pipeline step 1", "cross-validation fold 1 of 4").unwrap();
    for part in get(get(&u, "properties"), "message").as_array().unwrap() {
        assert!(placed.contains(part.as_str().unwrap()), "{placed}");
    }
    let labels = Labels::Numeric(s.y.data.iter().map(|v| f64::from(*v > 0.0)).collect());
    let o = Pls2Options::default();
    let classes = Gapped::<Plsda>::fit(&s.x, &labels, &o, &em(1, 1e-8)).unwrap();
    assert!(classes.warnings[0].contains("of patworks.classification.PLSDA (2 components)"));
}

#[test]
fn only_the_stable_components_are_estimated() {
    // Rank 2 with 4 components asked for: the model stops at 2.
    let (n, p) = (12, 8);
    let value = |i: usize, j: usize| {
        let (a, b) = ((i as f64 * 0.9).sin(), (i as f64 * 0.4).cos());
        2.0 + a * (j as f64 * 0.7).cos() + b * (j as f64 * 0.3).sin()
    };
    let x = Mat::new(n, p, (0..n * p).map(|k| value(k / p, k % p)).collect()).unwrap();
    let y: Vec<f64> = (0..n).map(|i| (i as f64 * 0.9).sin() - 2.0 * (i as f64 * 0.4).cos()).collect();
    let m = fit_one(&x, &y, 4, &stored());
    assert_eq!(m.model.max_stable_components, 2);
    let holed = with_gaps(&x, &[(1, 0), (1, 5), (4, 3), (9, 7)]);
    for method in [TSR, PMP] {
        let t = m.transform(&holed, method).unwrap();
        assert!(t.ill_conditioned.is_empty(), "no false warning: {:?}", t.ill_conditioned);
        for i in [1usize, 4, 9] {
            assert_eq!(t.value.row(i)[2..], [0.0, 0.0]);
        }
        assert!(worst(&t.value.data, &m.model.transform(&x).unwrap().data) <= 1e-12);
        assert!(worst(&m.predict(&holed, method).unwrap().value, &y) <= 1e-12);
    }
    // One observed variable cannot determine two scores: named, whatever the
    // rows beside it.
    let nearly: Vec<(usize, usize)> = (1..p).flat_map(|j| [(4, j), (9, j)]).chain([(1, 0)]).collect();
    let nearly = with_gaps(&x, &nearly);
    for method in [TSR, PMP] {
        assert_eq!(m.predict(&nearly, method).unwrap().ill_conditioned, [4, 9]);
        assert_eq!(m.predict_all_components(&nearly, method).unwrap().ill_conditioned, [4, 9]);
    }
    // No stable component (constant spectra): zero scores, the mean, no error.
    let flat = Mat::new(n, p, vec![3.0; n * p]).unwrap();
    let m = fit_one(&flat, &y, 1, &stored());
    assert_eq!(m.model.max_stable_components, 0);
    let empty = with_gaps(&flat, &(0..p).map(|j| (2, j)).chain([(0, 1)]).collect::<Vec<_>>());
    for method in [TSR, PMP] {
        assert!(m.transform(&empty, method).unwrap().value.data.iter().all(|v| *v == 0.0));
        assert_eq!(m.predict(&empty, method).unwrap().value[0], m.model.y_mean);
    }
}

// ------------------------------------------------------------------ held-out rows

/// Coefficients and held-out predictions of one fold: fit on `train`,
/// predict `test`.
fn em_fold(x: &Mat, y: &[f64], train: &[usize], test: &[usize]) -> (Vec<u64>, Vec<f64>) {
    let m = fit_one(&x.select_rows(train), &picked(y, train), 3, &em(500, 1e-8));
    (bits(&m.model.coef), m.predict(&x.select_rows(test), None).unwrap().value)
}

#[test]
fn a_gap_in_a_held_out_row_never_changes_the_fitted_model() {
    let b = beer();
    let gapped = lesson_gaps(&beer_grid(&b));
    let (train, test) = split(40, |i| i % 5 == 2);
    // New gaps in a held-out row, in variables that also have gaps in
    // training rows: elsewhere a leak through the column means stays hidden.
    let row = test[3];
    let extra: Vec<(usize, usize)> = (0..73)
        .filter(|&j| !gapped.get(row, j).is_nan() && train.iter().any(|&i| gapped.get(i, j).is_nan()))
        .step_by(9)
        .map(|j| (row, j))
        .collect();
    assert!(extra.len() >= 3);
    let more = with_gaps(&gapped, &extra);
    let others: Vec<usize> = (0..test.len()).filter(|k| test[*k] != row).collect();

    let (coef, p) = em_fold(&gapped, &b.y, &train, &test);
    let (coef_more, p_more) = em_fold(&more, &b.y, &train, &test);
    assert_eq!(coef, coef_more);
    assert_eq!(bits(&picked(&p, &others)), bits(&picked(&p_more, &others)));
    assert_ne!(p[3].to_bits(), p_more[3].to_bits());

    // The same through the chain, for each model of the engine's own loop.
    let groups: Vec<usize> = (0..40).map(|i| i / 10).collect();
    let folds: Vec<usize> = (0..40).map(|i| i % 5).collect();
    for steps in [
        r#"[{"step":"FittedImputer"}]"#,
        r#"[{"step":"FittedImputer","Strategy":"median"},{"step":"SNV"},{"step":"GroupCenter","Mode":"within"}]"#,
        r#"[{"step":"FittedImputer","Strategy":"interpolate"},{"step":"GroupCenter","Mode":"centroid"}]"#,
    ] {
        let chain = Chain::from_json(&Value::parse(steps).unwrap()).unwrap();
        let fold = |x: &Mat| {
            let g = |rows: &[usize]| rows.iter().map(|&i| groups[i]).collect::<Vec<_>>();
            let yt = picked(&b.y, &train);
            let (fitted, z) = chain.fit_transform_grouped(&x.select_rows(&train), &yt, None, Some(&g(&train))).unwrap();
            let new = fitted.transform_grouped(&x.select_rows(&test), Some(&g(&test))).unwrap();
            let o = RegressionOptions::default();
            let (pls, pcr, mlr) = (Pls::fit(&z, &yt, 3, false).unwrap(), Pcr::fit(&z, &yt, 3, o).unwrap(), Mlr::fit(&z, &yt, o).unwrap());
            let coef = [&pls.coef[..], &pcr.coef_with(3).unwrap()[..], &mlr.coef[..]].concat();
            (bits(&coef), [pls.predict(&new).unwrap(), pcr.predict(&new).unwrap(), mlr.predict(&new).unwrap()])
        };
        let ((coef, p), (coef_more, p_more)) = (fold(&gapped), fold(&more));
        assert_eq!(coef, coef_more, "{steps}");
        for (a, m) in p.iter().zip(&p_more) {
            assert_eq!(bits(&picked(a, &others)), bits(&picked(m, &others)), "{steps}");
        }
        // The engine's cross-validation is this fold by hand, bit for bit.
        let o = RegressionOptions::default();
        for (model, a, by_hand) in [(CvModel::Pls { scale: false }, 3, &p[0]), (CvModel::Pcr(o), 3, &p[1]), (CvModel::Mlr(o), 1, &p[2])] {
            let cv = cross_validate_chain_grouped(&gapped, &b.y, None, Some(&groups), &chain, &folds, &model, a).unwrap();
            assert_eq!(bits(&picked(cv.out_of_fold_predictions.row(a - 1), &test)), bits(by_hand), "{steps}");
        }
    }

    // The check sees a leak: imputing before the split changes the training
    // rows' fill, hence the coefficients and the other held-out predictions.
    let leaky = |x: &Mat| {
        let whole = fit_one(x, &b.y, 3, &em(500, 1e-8)).completed.unwrap();
        let m = Pls::fit(&whole.select_rows(&train), &picked(&b.y, &train), 3, false).unwrap();
        (bits(&m.coef), m.predict(&whole.select_rows(&test)).unwrap())
    };
    let ((coef, p), (coef_more, p_more)) = (leaky(&gapped), leaky(&more));
    assert_ne!(coef, coef_more);
    assert_ne!(bits(&picked(&p, &others)), bits(&picked(&p_more, &others)));
}

#[test]
fn an_em_template_on_complete_spectra_cross_validates_as_the_plain_model() {
    let b = beer();
    let folds: Vec<usize> = (0..40).map(|i| i % 5).collect();
    let cv = cross_validate(&b.x, &b.y, &folds, &CvModel::Pls { scale: false }, 3).unwrap();
    for k in 0..5 {
        let (train, test) = split(40, |i| i % 5 == k);
        let (_, p) = em_fold(&b.x, &b.y, &train, &test);
        assert_eq!(bits(&p), bits(&picked(cv.out_of_fold_predictions.row(2), &test)));
    }
}

#[test]
fn only_rows_with_gaps_are_told_to_name_another_method() {
    let b = beer();
    let pls = fit_one(&b.x, &b.y, 2, &stored());
    let pca = PcaModel::fit(&b.x, &PcaOptions::default()).unwrap();
    let mut infinite = b.test.clone();
    infinite.row_mut(2)[4] = f64::INFINITY;
    for (x, advice) in [(&with_gaps(&b.test, &[(2, 4)]), true), (&infinite, false)] {
        for e in [pls.predict(x, None).unwrap_err(), pca.transform(x, None).unwrap_err()] {
            assert_eq!((e.id, e.row), ("MATLAB:validators:mustBeFinite", Some(2)));
            assert_eq!(e.message.contains("tsr"), advice, "{}", e.message);
        }
        // The advice holds: with a method only the gap is accepted.
        for method in [TSR, PMP] {
            assert_eq!(pls.predict(x, method).is_ok(), advice);
        }
    }
}

// ------------------------------------------------------------------ OPLEC

#[test]
fn a_new_row_that_oplec_cannot_correct_is_an_error_naming_it() {
    let (n, p) = (12, 6);
    let y: Vec<f64> = (0..n).map(|i| 1.0 + 0.4 * (i as f64 * 1.7).sin()).collect();
    let mut data = Vec::new();
    for (i, c) in y.iter().enumerate() {
        let path = 1.0 + 0.2 * (i as f64 * 0.8).cos();
        data.extend((0..p).map(|j| path * (c * (1.0 + (j as f64 * 0.9).sin()) + 2.0 - 0.2 * j as f64)));
    }
    let x = Mat::new(n, p, data).unwrap();
    let mut flipped = x.clone();
    flipped.row_mut(7).iter_mut().for_each(|v| *v = -*v);
    let id = "patworks:preprocessing:NonPositivePathLength";
    for steps in [
        r#"[{"step":"OPLEC","NumComponents":2}]"#,
        // An imputer after OPLEC would fill the row with calibration means.
        r#"[{"step":"OPLEC","NumComponents":2},{"step":"FittedImputer"}]"#,
        r#"[{"step":"OPLEC","NumComponents":2},{"step":"FittedImputer"},{"step":"MeanCenter"}]"#,
    ] {
        let chain = Chain::from_json(&Value::parse(steps).unwrap()).unwrap();
        let (fitted, z) = chain.fit_transform(&x, &y, None).unwrap();
        assert_eq!(bits(&fitted.transform(&x).unwrap().data), bits(&z.data), "{steps}");
        let e = fitted.transform(&flipped).unwrap_err();
        assert_eq!((e.id, e.row), (id, Some(7)), "{steps}");
        assert!(e.message.contains("row 7 (0-based)"), "{}", e.message);
        // In a cross-validation the held-out row keeps its number in the data:
        // row 7 is the third of the rows 1, 4, 7 and 10.
        let folds: Vec<usize> = (0..n).map(|i| i % 3).collect();
        let only: Vec<usize> = (0..n).filter(|i| folds[*i] != 1).collect();
        let part = chain.fit_transform(&x.select_rows(&only), &picked(&y, &only), None).unwrap().0;
        let e = part.transform(&flipped.select_rows(&[1, 4, 7, 10])).unwrap_err();
        assert_eq!(e.row, Some(2));
        let moved = e.remap_rows(&[1, 4, 7, 10]);
        assert_eq!(moved.row, Some(7));
        assert!(moved.message.contains("row 7 (0-based)"), "{}", moved.message);
        // One fold that holds out row 7 first, so that no fit has seen it.
        let first: Vec<usize> = (0..n).map(|i| usize::from(i % 3 != 1)).collect();
        let e = cross_validate_chain_grouped(&flipped, &y, None, None, &chain, &first, &CvModel::Pls { scale: false }, 1).unwrap_err();
        assert_eq!((e.id, e.row), (id, Some(7)), "{}", e.message);
    }
    // On its own the step keeps PATworks' NaN row and warning.
    let step = patworks_core::smoothers::Smoother::Oplec { num_components: 2 };
    let fitted = step.fit(&x, Some(&column(&y)), None).unwrap();
    let (z, warnings) = fitted.transform_with_warnings(&flipped).unwrap();
    assert!(z.row(7).iter().all(|v| v.is_nan()) && z.row(6).iter().all(|v| v.is_finite()));
    assert!(warnings[0].contains(id));
}

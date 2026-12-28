//! Chains with computed features (PCA, SpectralBandFeatures,
//! ColumnTransformer, FeatureUnion) on beer.
//!
//! - `compose_reference.json` (tools/make_compose_reference.py, NumPy):
//!   every held-out prediction, RMSEC and RMSECV, to 1e-11 relative;
//! - the parts fitted by hand in every fold: no difference;
//! - equalities: PCA(k) then MLR is PCR(k); a union of one branch is its
//!   chain; passing everything on is no step; X beside itself predicts as X;
//! - no leak: altering one held-out row moves no other row of its fold, for
//!   each kind of step in a branch, and does when the composite is fitted
//!   before the split;
//! - what is refused, or fitted on the right columns, behind a composite.

mod common;

use common::{chain, chain_with, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::cv::{CvModel, CvResult};
use patworks_core::linear::RegressionOptions;
use patworks_core::pls2::Pls2Options;
use patworks_core::screening::Screen;
use patworks_core::search::Folds;
use patworks_core::supervised_pipeline::{cross_validate_chain, Chain};
use patworks_core::{Mat, Pls};

const PLS: CvModel = CvModel::Pls { scale: false };

struct Beer {
    x: Mat,
    y: Vec<f64>,
    axis: Vec<f64>,
    folds: Vec<usize>,
}

fn beer() -> Beer {
    let b = load_beer();
    let x = matrix(&b["calibration"]["X"]);
    Beer {
        y: flat(&b["calibration"]["y"]),
        axis: flat(&b["axis"]),
        folds: (0..x.rows).map(|i| i % 5).collect(),
        x,
    }
}

impl Beer {
    fn cv_of(&self, c: &Chain, model: &CvModel, count: usize) -> patworks_core::Result<CvResult> {
        cross_validate_chain(
            &self.x,
            &self.y,
            Some(&self.axis),
            c,
            &self.folds,
            model,
            count,
        )
    }
    fn cv(&self, steps: &str, count: usize) -> CvResult {
        self.cv_of(&chain(steps), &PLS, count)
            .unwrap_or_else(|e| panic!("{steps}: {e:?}"))
    }
}

fn columns(x: &Mat, columns: &[usize]) -> Mat {
    let data = (0..x.rows)
        .flat_map(|i| columns.iter().map(move |&j| x.get(i, j)))
        .collect();
    Mat::new(x.rows, columns.len(), data).unwrap()
}

fn beside(a: &Mat, b: &Mat) -> Mat {
    let data = (0..a.rows)
        .flat_map(|i| [a.row(i), b.row(i)].concat())
        .collect();
    Mat::new(a.rows, a.cols + b.cols, data).unwrap()
}

fn relative(a: &[f64], b: &[f64]) -> f64 {
    let scale = b.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    max_abs_diff(a, b) / scale
}

fn json(list: &[usize]) -> String {
    format!("{list:?}")
}

const SAVGOL: &str = r#"{"step":"SavGol","Window":11,"PolyOrder":2,"Derivative":1}"#;

#[test]
fn cross_validations_match_numpy() {
    let b = beer();
    for case in load("compose_reference.json")["cases"].as_array().unwrap() {
        let count = case["components"].as_u64().unwrap() as usize;
        let steps = case["steps"].to_string();
        let r = b.cv(&steps, count);
        let worst = [
            (&r.out_of_fold_predictions.data, "outOfFold"),
            (&r.rmsec, "rmsec"),
            (&r.rmsecv, "rmsecv"),
        ]
        .map(|(got, key)| relative(got, &flat(&case[key])));
        println!("{}: {worst:?}", case["name"]);
        assert!(
            worst.iter().all(|w| *w <= 1e-11),
            "{}: {worst:?}",
            case["name"]
        );
        let (fitted, z) = chain(&steps)
            .fit_transform(&b.x, &b.y, Some(&b.axis))
            .unwrap();
        assert_eq!(z.cols as u64, case["width"].as_u64().unwrap());
        assert_eq!(fitted.layout.width, z.cols);
        assert_eq!(fitted.layout.feature_names().len(), z.cols);
        assert!(chain(&steps).widest_output(b.x.cols) >= z.cols);
    }
}

/// Branches with a selector and a response filter, and a selector behind.
#[test]
fn every_fold_is_the_parts_fitted_by_hand() {
    let b = beer();
    let (low, high): (Vec<usize>, Vec<usize>) = ((0..300).collect(), (300..926).rev().collect());
    let first = r#"[{"step":"SNV"},{"step":"CovSelSelector","TopK":12}]"#;
    let second =
        r#"[{"step":"MSC"},{"step":"OSC","NumComponents":1},{"step":"PCA","NumComponents":6}]"#;
    let last = r#"[{"step":"StandardScaler"},{"step":"CovSelSelector","TopK":9}]"#;
    let steps = format!(
        r#"[{{"step":"ColumnTransformer","Branches":[
            {{"name":"low","steps":{first},"columns":{}}},
            {{"name":"high","steps":{second},"columns":{}}}]}},{}]"#,
        json(&low),
        json(&high),
        &last[1..last.len() - 1]
    );
    let count = 4;
    let r = b.cv(&steps, count);
    let mut oof = Mat::zeros(count, b.x.rows);
    for f in 0..5 {
        let (test, train): (Vec<usize>, Vec<usize>) = (0..b.x.rows).partition(|i| b.folds[*i] == f);
        let (xa, xb) = (b.x.select_rows(&train), b.x.select_rows(&test));
        let ya: Vec<f64> = train.iter().map(|&i| b.y[i]).collect();
        let part = |steps: &str, a: &Mat, t: &Mat| {
            let (fitted, z) = chain(steps).fit_transform(a, &ya, None).unwrap();
            (z, fitted.transform(t).unwrap())
        };
        let (la, lb) = part(first, &columns(&xa, &low), &columns(&xb, &low));
        let (ha, hb) = part(second, &columns(&xa, &high), &columns(&xb, &high));
        let (za, zb) = part(last, &beside(&la, &ha), &beside(&lb, &hb));
        for a in 1..=count {
            let model = Pls::fit(&za, &ya, a, false).unwrap();
            for (p, &i) in model.predict(&zb).unwrap().iter().zip(&test) {
                oof.data[(a - 1) * b.x.rows + i] = *p;
            }
        }
    }
    let worst = max_abs_diff(&r.out_of_fold_predictions.data, &oof.data);
    println!("by hand: {worst:e}");
    assert_eq!(worst, 0.0);

    let (fitted, _) = chain(&steps).fit_transform(&b.x, &b.y, None).unwrap();
    let selectors: Vec<_> = fitted
        .selectors
        .iter()
        .map(|s| {
            (
                s.branch.as_deref(),
                s.input_columns.len(),
                s.input_names.as_ref().map(Vec::len),
            )
        })
        .collect();
    assert_eq!(selectors, [(Some("low"), 300, None), (None, 0, Some(18))]);
    assert_eq!(
        fitted.selectors[1].input_names.as_ref().unwrap()[12],
        "high__pca0"
    );
    assert_eq!(fitted.filters[0].branch.as_deref(), Some("high"));
    // Columns of the chain's input, not of the branch.
    assert_eq!(fitted.filters[0].input_columns[0], 925);
}

#[test]
fn scores_then_mlr_is_pcr() {
    let b = beer();
    let pcr = b
        .cv_of(&chain("[]"), &CvModel::Pcr(RegressionOptions::default()), 6)
        .unwrap();
    for k in 1..=6 {
        let mlr = b
            .cv_of(
                &chain(&format!(r#"[{{"step":"PCA","NumComponents":{k}}}]"#)),
                &CvModel::Mlr(RegressionOptions::default()),
                1,
            )
            .unwrap();
        let worst = relative(
            &mlr.out_of_fold_predictions.data,
            pcr.out_of_fold_predictions.row(k - 1),
        );
        assert!(worst <= 1e-11, "{k}: {worst:e}");
    }
}

#[test]
fn composites_that_change_nothing_change_no_bit() {
    let b = beer();
    let union = |parts: &[(&str, &str)]| {
        let list: Vec<String> = parts
            .iter()
            .map(|(n, s)| format!(r#"{{"name":"{n}","steps":{s}}}"#))
            .collect();
        format!(
            r#"[{{"step":"FeatureUnion","Branches":[{}]}}]"#,
            list.join(",")
        )
    };
    let same = |a: &CvResult, b: &CvResult| {
        assert_eq!(a.out_of_fold_predictions, b.out_of_fold_predictions);
        assert_eq!((&a.rmsec, &a.rmsecv), (&b.rmsec, &b.rmsecv));
    };
    let inner = r#"[{"step":"MSC"},{"step":"CovSelSelector","TopK":20},{"step":"StandardScaler"}]"#;
    same(&b.cv(&union(&[("a", inner)]), 5), &b.cv(inner, 5));
    let plain = b.cv("[]", 5);
    same(&b.cv(&union(&[("a", r#""passthrough""#)]), 5), &plain);
    let twice = b.cv(
        &union(&[("a", r#""passthrough""#), ("b", r#""passthrough""#)]),
        5,
    );
    let worst = relative(
        &twice.out_of_fold_predictions.data,
        &plain.out_of_fold_predictions.data,
    );
    println!("X beside itself: {worst:e}");
    assert!(worst <= 1e-11, "{worst:e}");
}

/// Every step kind that learns, in a branch.
#[test]
fn an_altered_held_out_row_moves_no_other_row_of_its_fold() {
    let b = beer();
    let altered = 7; // fold 2
    let mut x = b.x.clone();
    for (j, v) in x.row_mut(altered).iter_mut().enumerate() {
        *v = *v * 1.4 + 0.2 * (j as f64 / 90.0).sin();
    }
    let changed = |r: &CvResult, s: &CvResult, same_fold: bool| {
        let n = b.x.rows;
        (0..r.out_of_fold_predictions.data.len()).any(|k| {
            let i = k % n;
            i != altered
                && (b.folds[i] == b.folds[altered]) == same_fold
                && r.out_of_fold_predictions.data[k].to_bits()
                    != s.out_of_fold_predictions.data[k].to_bits()
        })
    };
    let run = |x: &Mat, c: &Chain| {
        cross_validate_chain(x, &b.y, Some(&b.axis), c, &b.folds, &PLS, 3).unwrap()
    };
    for inner in [
        r#"{"step":"MSC"}"#,
        r#"{"step":"StandardScaler"}"#,
        r#"{"step":"PCA","NumComponents":5}"#,
        r#"{"step":"CovSelSelector","TopK":8}"#,
        r#"{"step":"OSC","NumComponents":1}"#,
        r#"{"step":"EISC"}"#,
    ] {
        let steps = format!(
            r#"[{{"step":"ColumnTransformer","Remainder":"passthrough","Branches":[
                {{"name":"a","steps":[{inner}],"columns":{}}}]}}]"#,
            json(&(0..500).collect::<Vec<_>>())
        );
        let c = chain(&steps);
        let (r, s) = (run(&b.x, &c), run(&x, &c));
        assert!(!changed(&r, &s, true), "{inner}: a held-out row leaks");
        assert!(changed(&r, &s, false), "{inner}: other folds train on it");
        // The control: fitted on all rows before the split, it does leak.
        let whole = |x: &Mat| {
            let z = c.fit_transform(x, &b.y, Some(&b.axis)).unwrap().1;
            cross_validate_chain(&z, &b.y, None, &chain("[]"), &b.folds, &PLS, 3).unwrap()
        };
        assert!(changed(&whole(&b.x), &whole(&x), true), "{inner}: control");
    }
}

/// A composite can return as many columns as it received, in another order:
/// spectra that belong to the input's columns must not be used behind it.
#[test]
fn nuisance_spectra_follow_the_columns_or_are_refused() {
    let b = beer();
    let external = Mat::new(
        6,
        926,
        (0..6 * 926)
            .map(|k| ((k / 926 + 1) as f64 * (k % 926) as f64 / 70.0).sin())
            .collect(),
    )
    .unwrap();
    let epo = r#"{"step":"EPO","NumComponents":2,"XExternal":{"$matrix":0}}"#;
    let (left, right): (Vec<usize>, Vec<usize>) = ((0..463).collect(), (463..926).collect());
    let swap = format!(
        r#"{{"step":"ColumnTransformer","Branches":[
            {{"name":"b","steps":"passthrough","columns":{}}},
            {{"name":"a","steps":"passthrough","columns":{}}}]}}"#,
        json(&right),
        json(&left)
    );
    let id = |steps: String, matrices: &[&Mat]| {
        let c = chain_with(&steps, matrices).unwrap();
        let fit = c.fit_transform(&b.x, &b.y, Some(&b.axis)).unwrap_err().id;
        assert_eq!(b.cv_of(&c, &PLS, 2).unwrap_err().id, fit);
        fit
    };
    for before in [&swap[..], r#"{"step":"PCA","NumComponents":4}"#] {
        assert_eq!(
            id(format!("[{before},{epo}]"), &[&external]),
            "patworks:preprocessing:ExternalWidth"
        );
    }
    // Refused even when their width happens to fit the scores or the bands.
    let four = columns(&external, &[0, 1, 2, 3]);
    let cuts: Vec<[f64; 2]> = (0..4)
        .map(|k| [b.axis[200 * k], b.axis[200 * k + 100]])
        .collect();
    let bands =
        format!(r#"{{"step":"SpectralBandFeatures","Bands":{cuts:?},"Measures":["area"]}}"#);
    let (fitted, _) = chain(&format!("[{bands}]"))
        .fit_transform(&b.x, &b.y, Some(&b.axis))
        .unwrap();
    assert_eq!(fitted.output_columns(), 4);
    for before in [r#"{"step":"PCA","NumComponents":4}"#, &bands[..]] {
        assert_eq!(
            id(format!("[{before},{epo}]"), &[&four]),
            "patworks:preprocessing:ExternalWidth",
            "{before}"
        );
    }
    // In front of it, and in a branch behind a range (the range is hoisted
    // out of the folds), they are cut to the right columns.
    let (start, end) = (b.axis[100], b.axis[799]);
    let range = format!(r#"{{"step":"RangeSelector","Ranges":[{start},{end}]}}"#);
    let picked: Vec<usize> = (0..700).rev().step_by(3).collect();
    let composed = chain_with(
        &format!(
            r#"[{range},{{"step":"ColumnTransformer","Branches":[
                {{"name":"a","steps":[{epo}],"columns":{}}}]}}]"#,
            json(&picked)
        ),
        &[&external],
    )
    .unwrap();
    let absolute: Vec<usize> = picked.iter().map(|j| j + 100).collect();
    let direct = chain_with(&format!("[{epo}]"), &[&columns(&external, &absolute)]).unwrap();
    let r = b.cv_of(&composed, &PLS, 3).unwrap();
    let s = cross_validate_chain(
        &columns(&b.x, &absolute),
        &b.y,
        None,
        &direct,
        &b.folds,
        &PLS,
        3,
    )
    .unwrap();
    assert_eq!(r.out_of_fold_predictions, s.out_of_fold_predictions);
    // The screen keeps the cut of a hoisted range too (it lost it before).
    let mut screen = Screen::new(
        b.x.clone(),
        Mat {
            rows: b.y.len(),
            cols: 1,
            data: b.y.clone(),
        },
        Some(b.axis.clone()),
        Folds::new(&b.folds).unwrap(),
        vec![
            composed,
            chain_with(&format!("[{range},{epo}]"), &[&external]).unwrap(),
        ],
        vec![1, 2, 3],
        false,
        None,
    )
    .unwrap();
    while screen.step() {}
    let o = screen.outcome(0).unwrap();
    assert_eq!(o.support, None);
    for (a, count) in o.counts.iter().enumerate() {
        let worst = max_abs_diff(
            count.oof.as_ref().unwrap(),
            r.out_of_fold_predictions.row(a),
        );
        assert!(worst <= 1e-12, "{worst:e}");
    }
    let o = screen.outcome(1).unwrap();
    assert_eq!(o.support.as_ref().unwrap()[0], 100);
    assert!(o.counts.iter().all(|c| c.result.is_ok()));
}

/// A position in nm must not turn into a column number because a step in
/// front of it left no axis (PATworks' "auto" reads it so).
#[test]
fn positions_behind_a_lost_axis_are_refused_not_read_as_indices() {
    let b = beer();
    let union = r#"{"step":"FeatureUnion","Branches":[
        {"name":"a","steps":[{"step":"SNV"}]},
        {"name":"b","steps":[{"step":"PCA","NumComponents":3}]}]}"#;
    let fit = |steps: &str, axis: Option<&[f64]>| {
        chain(&format!("[{steps}]")).fit_transform(&b.x, &b.y, axis)
    };
    let nm = Some(&b.axis[..]);
    let index: Vec<f64> = (0..b.x.cols).map(|j| j as f64).collect();
    for (name, option) in [
        ("RangeSelector", r#""Start":500,"End":900"#),
        ("BandNormalizer", r#""Start":500,"End":900"#),
        ("BandNormalizer", r#""End":900"#),
        ("PeakNormalizer", r#""Point":500"#),
        ("ConstantBaseline", r#""Start":500,"End":900"#),
        ("ReferenceBaseline", r#""ScaleReference":true,"Start":500"#),
    ] {
        let auto = format!(r#"{{"step":"{name}",{option}}}"#);
        let by_index = format!(r#"{{"step":"{name}",{option},"PositionUnits":"index"}}"#);
        for before in [union.to_string(), format!("{union},{{\"step\":\"SNV\"}}")] {
            let error = fit(&format!("{before},{auto}"), nm).unwrap_err();
            assert_eq!(error.id, "patworks:preprocessing:NoAxis", "{auto}");
            assert!(error.message.starts_with(name), "{}", error.message);
            // By index, on data without an axis and on an index axis: PATworks' reading.
            let (_, wanted) = fit(&format!("{before},{by_index}"), nm).unwrap();
            for axis in [None, Some(&index[..])] {
                let (_, z) = fit(&format!("{before},{auto}"), axis).unwrap();
                assert_eq!(z.data, wanted.data, "{auto}");
            }
        }
        // In a branch behind the step that computes features too.
        let inner = format!(
            r#"{{"step":"FeatureUnion","Branches":[{{"name":"c","steps":[{auto}]}}]}}"#
        );
        let error = fit(&format!("{union},{inner}"), nm).unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:NoAxis");
        assert!(error.message.contains("Branch \"c\""), "{}", error.message);
    }
    // Without a position there is nothing to misread, and a selector with an
    // axis of its own gives the steps after it one.
    fit(&format!(r#"{union},{{"step":"BandNormalizer"}}"#), nm).unwrap();
    let own: Vec<f64> = (0..b.x.cols + 3).map(|j| 400.0 + j as f64).collect();
    let picked = format!(r#"{{"step":"RangeSelector","Start":500,"End":900,"Axis":{own:?}}}"#);
    let (fitted, _) = fit(
        &format!(
            r#"{union},{picked},{{"step":"PeakNormalizer","Point":600}},{{"step":"MeanCenter"}}"#
        ),
        nm,
    )
    .unwrap();
    assert_eq!(fitted.layout.axis.unwrap()[0], 500.0);
    // A composite of columns keeps the axis: positions are wavelengths.
    let columns = r#"{"step":"FeatureUnion","Branches":[{"name":"a","steps":[{"step":"SNV"}]}]}"#;
    let (fitted, _) = fit(
        &format!(r#"{columns},{{"step":"RangeSelector","Start":1200,"End":1300}}"#),
        nm,
    )
    .unwrap();
    assert!(fitted
        .layout
        .axis
        .unwrap()
        .iter()
        .all(|v| (1200.0..=1300.0).contains(v)));
}

/// That the axis is lost is carried from item to item of the chain, until a
/// selector brings another.
#[test]
fn a_lost_axis_stays_lost_until_a_selector_brings_one() {
    let b = beer();
    let nm = &b.axis[..];
    let index: Vec<f64> = (0..b.x.cols).map(|j| j as f64).collect();
    let fit = |steps: &str, axis: &[f64]| {
        chain(&format!("[{steps}]")).fit_transform(&b.x, &b.y, Some(axis))
    };
    let union = r#"{"step":"FeatureUnion","Branches":[
        {"name":"a","steps":[{"step":"SNV"}]},
        {"name":"b","steps":[{"step":"PCA","NumComponents":3}]}]}"#;
    let columns = r#"{"step":"FeatureUnion","Branches":[
        {"name":"c","steps":[{"step":"SNV"}]},{"name":"d","steps":[{"step":"MeanCenter"}]}]}"#;
    let snv = r#"{"step":"SNV"}"#;
    // An item of its own: the steps before and after it are fitted apart.
    let smoother = r#"{"step":"GaussianSmoother","Sigma":1}"#;
    let filter = r#"{"step":"OSC","NumComponents":1}"#;
    let pca = r#"{"step":"PCA","NumComponents":5}"#;
    let range = |start: usize, end: usize| {
        format!(r#"{{"step":"RangeSelector","Start":{start},"End":{end}}}"#)
    };
    let refused = |steps: &str, axis: &[f64]| {
        let error = fit(steps, axis).map(|_| steps).unwrap_err();
        assert_eq!(error.id, "patworks:preprocessing:NoAxis", "{steps}");
        assert!(
            error.message.contains("RangeSelector: Start is an axis value (on data without wavelengths, the number of a column of the data)"),
            "{}",
            error.message
        );
    };
    for between in [
        columns.to_string(),
        format!("{columns},{columns}"),
        format!("{snv},{smoother}"),
        format!("{snv},{filter}"),
        format!("{snv},{smoother},{snv},{columns}"),
    ] {
        refused(&format!("{union},{between},{}", range(500, 900)), nm);
        // On an index axis nothing was lost, however far behind.
        fit(&format!("{union},{between},{}", range(500, 900)), &index).unwrap();
    }

    // A selector with an axis of its own: the position is a value on that one,
    // in the same run of steps and behind another item.
    let own: Vec<f64> = (0..b.x.cols + 3).map(|j| 400.0 + j as f64).collect();
    let kept = &own[100..=500];
    for selector in [
        format!(r#"{{"step":"RangeSelector","Start":500,"End":900,"Axis":{own:?}}}"#),
        format!(r#"{{"step":"IndexSelector","Features":{kept:?},"Axis":{own:?}}}"#),
    ] {
        for between in [String::new(), format!("{smoother},")] {
            let (fitted, z) = fit(
                &format!(r#"{union},{selector},{between}{{"step":"PeakNormalizer","Point":600}}"#),
                nm,
            )
            .unwrap();
            let at = fitted.layout.axis.unwrap().iter().position(|v| *v == 600.0);
            let at = at.unwrap();
            assert!((0..z.rows).all(|i| (z.get(i, at) - 1.0).abs() <= 1e-15));
        }
    }

    // Data without wavelengths: a position is a place as long as the columns
    // are numbered 0..p, then the number of a column of the data.
    fit(&format!("{pca},{}", range(0, 3)), &index).unwrap();
    fit(&format!("{},{pca},{}", range(0, 300), range(0, 3)), &index).unwrap();
    let (fitted, _) = fit(&format!("{},{}", range(100, 500), range(100, 200)), &index).unwrap();
    assert_eq!(
        fitted.layout.columns.unwrap(),
        (100..=200).collect::<Vec<_>>()
    );
    refused(&format!("{columns},{pca},{}", range(0, 3)), &index);
    refused(
        &format!("{},{union},{}", range(100, 500), range(0, 100)),
        &index,
    );
}

#[test]
fn columns_by_axis_range_follow_range_selector() {
    let b = beer();
    for (columns, ranges) in [
        (r#"{"start":1500,"end":1200.5}"#, "[1200.5,1500]"),
        (
            r#"[{"start":1800,"end":1900},{"start":1200,"end":1300}]"#,
            "[[1800,1900],[1200,1300]]",
        ),
    ] {
        let (range, _) = chain(&format!(
            r#"[{{"step":"RangeSelector","Ranges":{ranges}}}]"#
        ))
        .fit_transform(&b.x, &b.y, Some(&b.axis))
        .unwrap();
        let (branch, _) = chain(&format!(
            r#"[{{"step":"ColumnTransformer","Branches":[{{"name":"a","steps":"passthrough","columns":{columns}}}]}}]"#
        ))
        .fit_transform(&b.x, &b.y, Some(&b.axis))
        .unwrap();
        assert_eq!(
            branch.composites()[0].branches[0].columns,
            range.layout.columns.unwrap()
        );
        assert_eq!(branch.layout.axis, range.layout.axis);
    }
}

#[test]
fn values_that_are_not_finite_are_refused() {
    let b = beer();
    let union = |inner: &str| {
        chain(&format!(
            r#"[{{"step":"FeatureUnion","Branches":[{{"name":"a","steps":[{inner}]}},{{"name":"b","steps":"passthrough"}}]}}]"#
        ))
    };
    // A new row OPLEC cannot correct (non-positive path length): mixtures of
    // two bands under a path length, and one of them turned negative.
    let share: Vec<f64> = (0..20).map(|i| 0.1 + 0.04 * i as f64).collect();
    let band = |j: usize, at: f64| (-((j as f64 - at) / 8.0).powi(2)).exp();
    let mixtures = Mat::new(
        20,
        60,
        (0..20 * 60)
            .map(|k| {
                let (i, j) = (k / 60, k % 60);
                let path = 1.0 + 0.2 * (1.7 * i as f64).sin();
                path * (share[i] * band(j, 20.0) + (1.0 - share[i]) * band(j, 38.0))
            })
            .collect(),
    )
    .unwrap();
    let (fitted, _) = union(r#"{"step":"OPLEC","NumComponents":2}"#)
        .fit_transform(&mixtures, &share, None)
        .unwrap();
    let mut new = mixtures.select_rows(&[0, 1, 2]);
    new.row_mut(1).iter_mut().for_each(|v| *v = -*v);
    let e = fitted.transform(&new).unwrap_err();
    println!("{e:?}");
    // OPLEC on its own refuses the row; the branch keeps the id and the row.
    let (alone, _) = chain(r#"[{"step":"OPLEC","NumComponents":2}]"#)
        .fit_transform(&mixtures, &share, None)
        .unwrap();
    let own = alone.transform(&new).unwrap_err();
    assert_eq!(
        (own.id, own.row),
        ("patworks:preprocessing:NonPositivePathLength", Some(1))
    );
    assert_eq!((e.id, e.row), (own.id, own.row));
    assert!(e.message.contains("Branch \"a\"") && e.message.contains("row 1"));
    // At the fit: a step that refuses its own NaN is the branch's output
    // error too, and so are values a step let through (near the largest
    // double, h minus the group mean -h/3 overflows).
    let mut bad = mixtures.clone();
    bad.row_mut(1).iter_mut().for_each(|v| *v = -*v);
    let oplec = r#"{"step":"OPLEC","NumComponents":2}"#;
    let h = 1.7e308;
    let huge = Mat::new(3, 2, vec![h, h, -h, -h, -h, -h]).unwrap();
    let centre = r#"{"step":"GroupCenter","Mode":"centroid"}"#;
    for (inner, x, y, own) in [
        (oplec, &bad, &share[..], true),
        (centre, &huge, &[1.0, 2.0, 3.0][..], false),
    ] {
        let groups = vec![0; x.rows];
        let plain = chain(&format!("[{inner}]")).fit_transform_grouped(x, y, None, Some(&groups));
        match plain {
            Err(e) => assert!(
                own && e.id == "patworks:preprocessing:NonFiniteOutput",
                "{e:?}"
            ),
            Ok((_, z)) => assert!(!own && !z.is_finite(), "{inner}"),
        }
        let e = union(inner)
            .fit_transform_grouped(x, y, None, Some(&groups))
            .unwrap_err();
        println!("{e:?}");
        assert_eq!(e.id, "patworks:compose:InvalidOutput");
        assert_eq!(e.row, Some(if own { 1 } else { 0 }), "{e:?}");
        assert!(e.message.contains("Branch \"a\""), "{}", e.message);
    }
    // No gaps, even with an imputer in the branch.
    let mut gaps = b.x.clone();
    gaps.row_mut(3)[5] = f64::NAN;
    let e = union(r#"{"step":"FittedImputer"}"#)
        .fit_transform(&gaps, &b.y, None)
        .unwrap_err();
    assert_eq!((e.id, e.row), ("MATLAB:validators:mustBeFinite", Some(3)));
    let (fitted, _) = union(r#"{"step":"SNV"}"#)
        .fit_transform(&b.x, &b.y, None)
        .unwrap();
    assert_eq!(
        fitted.transform(&gaps).unwrap_err().id,
        "MATLAB:validators:mustBeFinite"
    );
}

/// Gaps in front of PCA as a step: the message names the row (of the whole
/// data in a cross-validation) and advises what a chain can do, not the
/// MissingX="em" the step refuses.
#[test]
fn gaps_before_a_pca_step_name_the_row_and_a_way_out() {
    let b = beer();
    let mut gaps = b.x.clone();
    gaps.row_mut(7)[5] = f64::NAN;
    let pca = r#"{"step":"PCA","NumComponents":2}"#;
    let c = chain(&format!("[{pca}]"));
    let (fitted, _) = c.fit_transform(&b.x, &b.y, None).unwrap();
    let cv = |c: &_| cross_validate_chain(&gaps, &b.y, None, c, &b.folds, &PLS, 2);
    for e in [
        c.fit_transform(&gaps, &b.y, None).unwrap_err(),
        fitted.transform(&gaps).unwrap_err(),
        cv(&c).unwrap_err(),
    ] {
        assert_eq!(e.id, "MATLAB:validators:mustBeFinite");
        assert!(e.message.contains("row 7 (0-based)"), "{}", e.message);
        assert!(
            !e.message.to_lowercase().contains("missingx"),
            "{}",
            e.message
        );
        assert!(e.message.contains("in a step before it"), "{}", e.message);
    }
    // The advice works.
    let filled = chain(&format!(r#"[{{"step":"FittedImputer"}},{pca}]"#));
    assert!(cv(&filled).unwrap().out_of_fold_predictions.is_finite());
}

#[test]
fn components_are_bounded_by_the_widest_output() {
    let b = beer();
    let narrow = chain(r#"[{"step":"PCA","NumComponents":2}]"#);
    assert_eq!(narrow.widest_output(926), 2);
    assert!(b.cv_of(&narrow, &PLS, 3).is_err());
    assert!(b.cv_of(&narrow, &PLS, 2).is_ok());
    // Six columns beside their three scores give nine features.
    let small = columns(&b.x, &[0, 150, 300, 450, 600, 750]);
    let wider = chain(
        r#"[{"step":"FeatureUnion","Branches":[
            {"name":"a","steps":[{"step":"SNV"}]},{"name":"b","steps":[{"step":"SavGol","Window":3}]}]}]"#,
    );
    assert_eq!(wider.widest_output(6), 12);
    let r = cross_validate_chain(&small, &b.y, None, &wider, &b.folds, &PLS, 7).unwrap();
    assert_eq!(r.max_components, 7);
    // An exported program has the scores of a PCA, but no composite.
    let portable = |steps: &Chain| {
        let fitted = steps.fit_transform(&small, &b.y, None).unwrap().0;
        fitted.portable_stages()
    };
    let scores = chain(r#"[{"step":"SNV"},{"step":"PCA","NumComponents":2}]"#);
    assert_eq!(portable(&scores).unwrap().len(), 3);
    let refused = portable(&wider).unwrap_err();
    assert_eq!(refused.id, "patworks:io:UnsupportedExport");
    assert!(refused.message.starts_with("Step 1 (FeatureUnion)"));
}

/// A branch whose own steps widen its columns: the bound of the component
/// count follows the branch inside, and every fold is the parts by hand.
#[test]
fn a_branch_can_widen_its_own_columns() {
    let b = beer();
    let inner = r#"{"step":"FeatureUnion","Branches":[
        {"name":"p","steps":[{"step":"SNV"}]},
        {"name":"q","steps":[{"step":"VectorNormalizer"}]},
        {"name":"r","steps":"passthrough"}]}"#;
    let picked = [0, 150, 300, 450];
    let four = columns(&b.x, &picked);
    let union = chain(&format!("[{inner}]"));
    assert_eq!(union.widest_output(4), 12);
    // One branch: 3 columns become 9, and a fourth is passed on.
    let nested = chain(&format!(
        r#"[{{"step":"ColumnTransformer","Remainder":"passthrough","Branches":[
            {{"name":"wide","columns":[0,1,2],"steps":[{inner}]}}]}}]"#
    ));
    assert_eq!(nested.widest_output(4), 10);
    // More components than the four columns; 11 are beyond the bound.
    let count = 6;
    let r = cross_validate_chain(&four, &b.y, None, &nested, &b.folds, &PLS, count).unwrap();
    let e = cross_validate_chain(&four, &b.y, None, &nested, &b.folds, &PLS, 11).unwrap_err();
    assert_eq!(e.id, "patworks:regression:TooManyComponents", "{e:?}");
    // By hand: each part fitted on the training rows, joined, PLS on them.
    let three = columns(&four, &[0, 1, 2]);
    let fourth = columns(&four, &[3]);
    let snv = chain(r#"[{"step":"SNV"}]"#);
    let unit = chain(r#"[{"step":"VectorNormalizer"}]"#);
    for fold in 0..5 {
        let (test, train): (Vec<usize>, Vec<usize>) =
            (0..b.x.rows).partition(|&i| b.folds[i] == fold);
        let y: Vec<f64> = train.iter().map(|&i| b.y[i]).collect();
        let (s, zs) = snv
            .fit_transform(&three.select_rows(&train), &y, None)
            .unwrap();
        let (g, zg) = unit
            .fit_transform(&three.select_rows(&train), &y, None)
            .unwrap();
        let joined = |s: Mat, g: Mat, rows: &[usize]| {
            beside(
                &beside(&beside(&s, &g), &three.select_rows(rows)),
                &fourth.select_rows(rows),
            )
        };
        let z = joined(zs, zg, &train);
        let new = three.select_rows(&test);
        let z_test = joined(
            s.transform(&new).unwrap(),
            g.transform(&new).unwrap(),
            &test,
        );
        let model = Pls::fit(&z, &y, count, false).unwrap();
        let hand = model.predict(&z_test).unwrap();
        for (k, &i) in test.iter().enumerate() {
            let got = r.out_of_fold_predictions.row(count - 1)[i];
            assert_eq!(got.to_bits(), hand[k].to_bits(), "fold {fold}, row {i}");
        }
    }
}

/// Class labels are no responses: refused before anything is fitted, at the
/// top level and in a branch.
#[test]
fn class_screens_take_no_step_that_learns_from_responses() {
    use patworks_core::class_metrics::Labels;
    let b = beer();
    let labels = Labels::Numeric((0..b.x.rows).map(|i| (i % 2) as f64).collect());
    for inner in [
        r#"{"step":"CovSelSelector","TopK":8}"#,
        r#"{"step":"OSC","NumComponents":1}"#,
        r#"{"step":"OPLEC","NumComponents":2}"#,
    ] {
        let steps = format!(
            r#"[{{"step":"FeatureUnion","Branches":[{{"name":"a","steps":[{{"step":"SNV"}},{inner}]}}]}}]"#
        );
        for steps in [format!("[{inner}]"), steps] {
            let e = Screen::classes(
                b.x.clone(),
                labels.clone(),
                None,
                Folds::new(&b.folds).unwrap(),
                vec![chain("[]"), chain(&steps)],
                vec![1],
                Pls2Options::default(),
                None,
            );
            let e = e.err().expect("refused");
            assert_eq!(e.id, "patworks:preprocessing:MissingResponse", "{steps}");
        }
    }
}

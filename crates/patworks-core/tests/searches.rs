//! The searches' cross-validation on a list of splits
//! (`search::Folds::of_splits`): what a list that says no more than fold ids
//! gives is held to the bit against the fold ids, and so is each repeat of a
//! repeated design against that repeat alone. Then the edges: one split, rows
//! that are never held out or three times, a count above the shortest training
//! list, a split without weight, and the lists `validateSplits.m` refuses.
//! The numbers of designs against other programs are in
//! `tools/check_searches.mjs`.

use patworks_core::class_metrics::Labels;
use patworks_core::cv::CvModel;
use patworks_core::interval_pls::{
    interval_pls_search, interval_pls_search_several, multi_interval_pls_search,
    multi_interval_pls_search_several, HeldOut, MultiOptions, PathOptions, PathRow, WindowSpec,
};
use patworks_core::json::Value;
use patworks_core::mt19937::Mt19937;
use patworks_core::pipeline::Preprocessing;
use patworks_core::pls2::Pls2Options;
use patworks_core::screening::Screen;
use patworks_core::search::{cv_score, Aggregation, Candidate, Folds, GridSearch, PreparedCv};
use patworks_core::supervised_pipeline::Chain;
use patworks_core::{Mat, RegressionOptions};

type Splits = Vec<(Vec<usize>, Vec<usize>)>;

/// 24 spectra of 30 variables with two bands and scatter, and their response.
fn data() -> (Mat, Vec<f64>) {
    let (n, p) = (24, 30);
    let mut stream = Mt19937::matlab(11);
    let mut x = Vec::with_capacity(n * p);
    let mut y = Vec::with_capacity(n);
    for _ in 0..n {
        let (a, b, scatter) = (stream.rand(), stream.rand(), 1.0 + 0.3 * stream.rand());
        for j in 0..p {
            let band = |at: f64, width: f64| 1.0 / (1.0 + ((j as f64 - at) / width).powi(2));
            x.push(
                scatter * (1.0 + a * band(8.0, 2.0) + b * band(21.0, 3.0)) + 0.01 * stream.rand(),
            );
        }
        y.push(2.0 * a - b);
    }
    (Mat::new(n, p, x).unwrap(), y)
}

fn steps(json: &str) -> Preprocessing {
    Preprocessing::from_json(&Value::parse(json).unwrap()).unwrap()
}

/// Fold ids as a list of splits.
fn splits_of(ids: &[usize]) -> Splits {
    let folds = Folds::new(ids).unwrap();
    folds.train.into_iter().zip(folds.test).collect()
}

fn candidates() -> Vec<Candidate> {
    let regression = RegressionOptions {
        fit_intercept: true,
        scale: true,
    };
    let mut list = Vec::new();
    for chain in [
        r#"[{"step":"SNV"}]"#,
        r#"[{"step":"SNV"},{"step":"MSC"}]"#,
        r#"[{"step":"MSC"},{"step":"MeanCenter"}]"#,
    ] {
        for components in [3, 1, 2] {
            for model in [CvModel::Pls { scale: false }, CvModel::Pcr(regression)] {
                list.push(Candidate {
                    preprocessing: steps(chain),
                    model,
                    components,
                });
            }
        }
    }
    list
}

fn grid(folds: Folds) -> Vec<Vec<f64>> {
    let (x, y) = data();
    let mut search = GridSearch::on(x, y, None, folds, candidates()).unwrap();
    search.run();
    (0..candidates().len())
        .map(|k| search.outcome(k).unwrap().as_ref().unwrap().clone())
        .collect()
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|v| v.to_bits()).collect()
}

#[test]
fn a_partition_as_splits_gives_the_bits_of_its_fold_ids() {
    let (x, y) = data();
    for ids in [
        (0..24).map(|i| i % 5).collect::<Vec<_>>(),
        (0..24).map(|i| i / 9).collect(),
        (0..24).map(|i| (i * 7) % 4).collect(),
    ] {
        let by_ids = Folds::new(&ids).unwrap();
        let by_splits = Folds::of_splits(splits_of(&ids), 24).unwrap();
        assert_eq!((by_splits.samples(), by_splits.places()), (24, 24));
        let by_row = |values: &[f64]| -> Vec<f64> {
            let mut out = vec![f64::NAN; 24];
            for (value, row) in values.iter().zip(&by_splits.rows) {
                out[*row] = *value;
            }
            out
        };
        for (k, (a, b)) in grid(by_ids.clone())
            .iter()
            .zip(grid(by_splits.clone()))
            .enumerate()
        {
            assert_eq!(bits(a), bits(&by_row(&b)), "candidate {k}");
        }
        let pre = steps(r#"[{"step":"SNV"},{"step":"MSC"}]"#);
        let model = CvModel::Pls { scale: true };
        let one = PreparedCv::new(&x, None, &pre, &ids).unwrap();
        let other = PreparedCv::on(&x, None, &pre, by_splits.clone()).unwrap();
        let a = one.run(&y, &model, 2).unwrap();
        let b = other.run(&y, &model, 2).unwrap();
        let weights: Vec<f64> = (0..24).map(|i| (i % 3) as f64).collect();
        for count in 0..2 {
            assert_eq!(bits(a.row(count)), bits(&by_row(b.row(count))));
            for metric in ["rmse", "r2", "mae", "sep"] {
                for aggregation in [Aggregation::Pooled, Aggregation::MeanFold] {
                    for w in [None, Some(weights.as_slice())] {
                        let score = |values: &[f64], folds: &Folds| {
                            let s = cv_score(&y, values, folds, metric, aggregation, w).unwrap();
                            [vec![s.score, s.pooled, s.mean], s.folds].concat()
                        };
                        assert_eq!(
                            bits(&score(a.row(count), &by_ids)),
                            bits(&score(b.row(count), &by_splits)),
                            "{metric}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn each_repeat_gives_the_bits_of_that_repeat_alone() {
    let repeats: Vec<Vec<usize>> = [1, 5, 7]
        .iter()
        .map(|step| (0..24).map(|i| (i * step / 2) % 4).collect())
        .collect();
    let design = repeats.iter().flat_map(|ids| splits_of(ids)).collect();
    let together = grid(Folds::of_splits(design, 24).unwrap());
    for (r, ids) in repeats.iter().enumerate() {
        let order = Folds::of_splits(splits_of(ids), 24).unwrap().rows;
        for (k, alone) in grid(Folds::new(ids).unwrap()).iter().enumerate() {
            let expected: Vec<f64> = order.iter().map(|i| alone[*i]).collect();
            assert_eq!(
                bits(&together[k][24 * r..24 * (r + 1)]),
                bits(&expected),
                "repeat {r}, candidate {k}"
            );
        }
    }
}

#[test]
fn one_split_rows_left_out_and_rows_held_out_three_times() {
    let (_, y) = data();
    // Row 20 is held out three times, 23 never; the last list goes back in time.
    let splits: Splits = vec![
        ((0..18).collect(), vec![18, 19, 20]),
        ((0..20).collect(), vec![20, 21]),
        ((2..19).rev().collect(), vec![22, 20]),
    ];
    let together = grid(Folds::of_splits(splits.clone(), 24).unwrap());
    let mut at = 0;
    for split in &splits {
        let folds = Folds::of_splits(vec![split.clone()], 24).unwrap();
        assert_eq!((folds.count(), folds.places()), (1, split.1.len()));
        for (alone, all) in grid(folds).iter().zip(&together) {
            assert_eq!(bits(alone), bits(&all[at..at + split.1.len()]));
        }
        at += split.1.len();
    }
    assert_eq!(at, 7);
    // Held-out rows in another order: the same predictions, in that order.
    let mut turned = splits.clone();
    turned.iter_mut().for_each(|(_, test)| test.reverse());
    for (a, b) in together
        .iter()
        .zip(grid(Folds::of_splits(turned, 24).unwrap()))
    {
        let turned = [&b[0..3], &b[3..5], &b[5..7]]
            .map(|part| part.iter().rev().copied().collect::<Vec<_>>());
        assert_eq!(bits(a), bits(&turned.concat()));
    }
    // Every appearance counts in the pooled score, each split once in the mean.
    let folds = Folds::of_splits(splits, 24).unwrap();
    let predicted = &together[0];
    let errors: Vec<f64> = predicted
        .iter()
        .zip(&folds.rows)
        .map(|(v, i)| (v - y[*i]).powi(2))
        .collect();
    let rmse = |e: &[f64]| (e.iter().sum::<f64>() / e.len() as f64).sqrt();
    let s = cv_score(&y, predicted, &folds, "rmse", Aggregation::MeanFold, None).unwrap();
    let parts = [
        rmse(&errors[0..3]),
        rmse(&errors[3..5]),
        rmse(&errors[5..7]),
    ];
    assert!((s.pooled - rmse(&errors)).abs() < 1e-14);
    assert!((s.score - parts.iter().sum::<f64>() / 3.0).abs() < 1e-14);
}

#[test]
fn a_count_above_the_shortest_training_list_fails_alone() {
    let (x, y) = data();
    let windows: Splits = (1..4)
        .map(|k| ((0..5 * k).collect(), (5 * k..5 * k + 5).collect()))
        .collect();
    let list = [2, 6, 4]
        .iter()
        .map(|&components| Candidate {
            preprocessing: steps(r#"[{"step":"SNV"}]"#),
            model: CvModel::Pls { scale: false },
            components,
        })
        .collect();
    let folds = Folds::of_splits(windows, 24).unwrap();
    let mut search = GridSearch::on(x, y, None, folds, list).unwrap();
    search.run();
    assert!(search.outcome(0).unwrap().is_ok() && search.outcome(2).unwrap().is_ok());
    let error = search.outcome(1).unwrap().as_ref().unwrap_err();
    assert_eq!(error.id, "patworks:regression:TooManyComponents");
    assert!(error.message.contains("has 5 samples"), "{}", error.message);
}

#[test]
fn a_split_without_weight_is_left_to_the_pooled_score() {
    let folds = Folds::of_splits(vec![(vec![0, 1], vec![3, 2]), (vec![0, 3], vec![4])], 5).unwrap();
    let y = [1.0, 2.0, 3.0, 4.0, 5.0];
    let p = [4.5, 3.25, 5.0]; // rows 3, 2 and 4
    let w = [1.0, 1.0, 3.0, 1.0, 0.0];
    let score = |aggregation| cv_score(&y, &p, &folds, "rmse", aggregation, Some(&w));
    let pooled = score(Aggregation::Pooled).unwrap();
    assert!(pooled.folds[1].is_nan() && pooled.mean.is_nan());
    let expected = ((0.25 + 3.0 * 0.0625) / 4.0f64).sqrt();
    assert!((pooled.score - expected).abs() < 1e-15);
    assert_eq!(
        score(Aggregation::MeanFold).unwrap_err().id,
        "patworks:modelSelection:InvalidWeights"
    );
}

#[test]
fn lists_that_are_no_splits_are_refused() {
    let refused = |splits: Splits, words: &str| {
        let error = Folds::of_splits(splits, 6).unwrap_err();
        assert_eq!(error.id, "patworks:modelSelection:InvalidSplits");
        assert!(error.message.contains(words), "{}", error.message);
    };
    refused(vec![], "nonempty list");
    refused(vec![(vec![], vec![1])], "nonempty, distinct");
    refused(vec![(vec![1], vec![])], "nonempty, distinct");
    refused(vec![(vec![0, 1, 0], vec![2])], "nonempty, distinct");
    refused(vec![(vec![0, 1], vec![2, 2])], "nonempty, distinct");
    refused(
        vec![(vec![0, 1], vec![2]), (vec![0, 1], vec![1, 2])],
        "must not overlap",
    );
    refused(vec![(vec![0, 6], vec![2])], "smaller than the number");
}

// ------------------------------------------------------------------ the interval searches

/// No preprocessing, a step for all rows at once, and one that learns.
fn recipes() -> Vec<Chain> {
    [
        "[]",
        r#"[{"step":"SNV"}]"#,
        r#"[{"step":"SNV"},{"step":"MSC"}]"#,
    ]
    .iter()
    .map(|text| Chain::from_json(&Value::parse(text).unwrap()).unwrap())
    .collect()
}

fn windows() -> WindowSpec {
    WindowSpec {
        width: Some(6),
        ..WindowSpec::default()
    }
}

/// Every number of the rows, as bits, and what failed.
fn told(rows: &[PathRow]) -> Vec<(Vec<u64>, String)> {
    rows.iter()
        .map(|r| {
            (
                bits(&[r.mean_score, r.pooled_score, r.selection_score]),
                format!("{:?} {} {}", r.rank, r.error_id, r.error_message),
            )
        })
        .collect()
}

fn path_options() -> Vec<PathOptions> {
    use patworks_core::interval_pls::Aggregation::{MeanFold, Pooled};
    let weights: Vec<f64> = (0..24).map(|i| (i % 3) as f64).collect();
    let mut list = Vec::new();
    for scoring in ["rmse", "r2"] {
        for aggregation in [Pooled, MeanFold] {
            for weights in [None, Some(weights.clone())] {
                list.push(PathOptions {
                    components: vec![1, 3, 7],
                    scoring: scoring.into(),
                    aggregation,
                    weights,
                    ..PathOptions::default()
                });
            }
        }
    }
    list
}

/// Whether two scores are one but for rounding.
fn near(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.abs().max(b.abs()) || a.is_nan() && b.is_nan()
}

#[test]
fn one_response_given_twice_is_searched_as_that_one() {
    let (x, y) = data();
    let twice = Mat::new(24, 2, y.iter().flat_map(|v| [*v, *v]).collect()).unwrap();
    let ids: Vec<usize> = (0..24).map(|i| (i * 7) % 5).collect();
    let folds = || Folds::of_splits(splits_of(&ids), 24).unwrap();
    let (spec, recipes_) = (windows(), recipes());
    let same_rows = |a: &[PathRow], b: &[PathRow]| {
        a.len() == b.len()
            && a.iter().zip(b).all(|(a, b)| {
                near(a.selection_score, b.selection_score) && a.error_id == b.error_id
            })
    };
    let same_values = |one: &[f64], two: &[f64]| {
        two.len() == 2 * one.len() && two.iter().enumerate().all(|(k, v)| near(one[k / 2], *v))
    };
    for options in path_options() {
        let held = folds();
        for by_row in [true, false] {
            let design = || match by_row {
                true => HeldOut::FoldIds(&ids),
                false => HeldOut::Splits(&held),
            };
            let one = interval_pls_search(
                &x,
                &y,
                None,
                None,
                &spec,
                &recipes_,
                None,
                design(),
                &options,
            )
            .unwrap();
            let two = interval_pls_search_several(
                &x,
                &twice,
                None,
                None,
                &spec,
                &recipes_,
                None,
                design(),
                &options,
            )
            .unwrap();
            assert!(same_rows(&one.path.rows, &two.path.rows));
            assert_eq!(
                (one.best_interval, one.best_components),
                (two.best_interval, two.best_components)
            );
            assert!(same_values(
                &one.path.best_predictions,
                &two.path.best_predictions
            ));
        }
        let multi = MultiOptions::default();
        let one = multi_interval_pls_search(
            &x,
            &y,
            None,
            None,
            &spec,
            &recipes_,
            None,
            HeldOut::Splits(&held),
            &options,
            &multi,
        )
        .unwrap();
        let two = multi_interval_pls_search_several(
            &x,
            &twice,
            None,
            None,
            &spec,
            &recipes_,
            None,
            HeldOut::Splits(&held),
            &options,
            &multi,
        )
        .unwrap();
        assert_eq!(one.selected_intervals, two.selected_intervals);
        assert!(near(one.best_score, two.best_score));
    }
    let weights: Vec<f64> = (0..24).map(|i| (i % 3) as f64).collect();
    for weights in [None, Some(weights)] {
        let screened = |y: Mat| {
            let w = weights.clone();
            let mut s = Screen::new(
                x.clone(),
                y,
                None,
                folds(),
                recipes(),
                vec![1, 3, 7],
                false,
                w,
            )
            .unwrap();
            while s.step() {}
            s
        };
        let (one, two) = (
            screened(Mat::new(24, 1, y.clone()).unwrap()),
            screened(twice.clone()),
        );
        for k in 0..one.num_pipelines() {
            for (a, b) in one
                .outcome(k)
                .unwrap()
                .counts
                .iter()
                .zip(&two.outcome(k).unwrap().counts)
            {
                let (m, n) = (a.result.as_ref().unwrap(), b.result.as_ref().unwrap());
                for (v, w) in [
                    (m.rmsec, n.rmsec),
                    (m.rmsecv, n.rmsecv),
                    (m.ratio, n.ratio),
                    (m.r2_cal, n.r2_cal),
                    (m.r2_cv, n.r2_cv),
                    (m.sep_cv, n.sep_cv),
                    (m.syx_cv, n.syx_cv),
                    (m.slope_cv, n.slope_cv),
                ] {
                    assert!(near(v, w), "{v} {w}");
                }
                assert!((m.bias_cv - n.bias_cv).abs() <= 1e-12);
                assert!(same_values(
                    a.oof.as_ref().unwrap(),
                    b.oof.as_ref().unwrap()
                ));
                assert!(a
                    .fold_rmse
                    .iter()
                    .zip(&b.fold_rmse)
                    .all(|(v, w)| near(*v, *w)));
            }
        }
    }
}

#[test]
fn interval_searches_on_a_partition_as_splits_give_the_bits_of_its_fold_ids() {
    let (x, y) = data();
    let ids: Vec<usize> = (0..24).map(|i| (i * 7) % 5).collect();
    let folds = Folds::of_splits(splits_of(&ids), 24).unwrap();
    let by_place = |values: &[f64]| -> Vec<f64> { folds.rows.iter().map(|i| values[*i]).collect() };
    for options in path_options() {
        let one = |held| {
            interval_pls_search(
                &x,
                &y,
                None,
                None,
                &windows(),
                &recipes(),
                None,
                held,
                &options,
            )
            .unwrap()
        };
        let (a, b) = (one(HeldOut::FoldIds(&ids)), one(HeldOut::Splits(&folds)));
        assert_eq!(told(&a.path.rows), told(&b.path.rows));
        assert_eq!(a.path.best_row, b.path.best_row);
        assert_eq!(
            bits(&by_place(&a.path.best_predictions)),
            bits(&b.path.best_predictions)
        );
        assert_eq!(
            bits(&a.path.best_fold_scores),
            bits(&b.path.best_fold_scores)
        );
        let several = |held| {
            multi_interval_pls_search(
                &x,
                &y,
                None,
                None,
                &windows(),
                &recipes(),
                None,
                held,
                &options,
                &MultiOptions::default(),
            )
            .unwrap()
        };
        let (a, b) = (
            several(HeldOut::FoldIds(&ids)),
            several(HeldOut::Splits(&folds)),
        );
        let rows = |list: &[patworks_core::interval_pls::SubsetRow]| {
            told(&list.iter().map(|r| r.row.clone()).collect::<Vec<_>>())
        };
        assert_eq!(rows(&a.rows), rows(&b.rows));
        assert_eq!(a.selected_intervals, b.selected_intervals);
        assert_eq!(
            bits(&by_place(&a.best_predictions)),
            bits(&b.best_predictions)
        );
    }
}

#[test]
fn fitted_rows_of_long_lists_are_refused_and_those_of_folds_are_not() {
    let (x, y) = data();
    // 2^24 values over 24 rows of 30 variables: 23302 splits hold more.
    let ids: Vec<usize> = (0..24).map(|i| i % 2).collect();
    let options = PathOptions {
        components: vec![1],
        ..PathOptions::default()
    };
    let half = splits_of(&ids);
    let run = |count: usize, recipe: &Chain| {
        let list = half.iter().cloned().cycle().take(count).collect();
        let folds = Folds::of_splits(list, 24).unwrap();
        let spec = WindowSpec {
            width: Some(30),
            ..WindowSpec::default()
        };
        let recipe = std::slice::from_ref(recipe);
        interval_pls_search(
            &x,
            &y,
            None,
            None,
            &spec,
            recipe,
            None,
            HeldOut::Splits(&folds),
            &options,
        )
    };
    let error = run(23_302, &recipes()[2]).unwrap_err();
    assert_eq!(error.id, "patworks:modelSelection:SplitBudget");
    assert!(
        error.message.contains("16777440") && error.message.contains("16777216"),
        "{}",
        error.message
    );
    // What learns nothing keeps nothing.
    assert!(run(23_302, &recipes()[1]).is_ok());
}

// ------------------------------------------------------------------ the screens

/// The held-out predictions of a partition as splits are those of its fold
/// ids, to the bit; the statistics add them up in another order.
#[test]
fn screens_on_a_partition_as_splits_predict_the_bits_of_its_fold_ids() {
    let (x, y) = data();
    let ids: Vec<usize> = (0..24).map(|i| (i * 7) % 5).collect();
    let folds = || Folds::of_splits(splits_of(&ids), 24).unwrap();
    let rows = folds().rows;
    let labels = Labels::Text(
        y.iter()
            .map(|v| if *v < 0.5 { "low" } else { "high" }.to_string())
            .collect(),
    );
    let weights: Vec<f64> = (0..24).map(|i| (i % 3) as f64).collect();
    let near = |a: f64, b: f64| assert!((a - b).abs() <= 1e-14 || a.is_nan() && b.is_nan());
    for weights in [None, Some(weights)] {
        let values = |folds| {
            let y = Mat::new(24, 1, y.clone()).unwrap();
            let (x, w) = (x.clone(), weights.clone());
            let mut s = Screen::new(x, y, None, folds, recipes(), vec![1, 3, 7], false, w).unwrap();
            while s.step() {}
            s
        };
        let classes = |folds| {
            let (x, l, w) = (x.clone(), labels.clone(), weights.clone());
            let o = Pls2Options::default();
            let mut s = Screen::classes(x, l, None, folds, recipes(), vec![1, 3], o, w).unwrap();
            while s.step() {}
            s
        };
        let (a, b) = (values(Folds::new(&ids).unwrap()), values(folds()));
        let (c, d) = (classes(Folds::new(&ids).unwrap()), classes(folds()));
        for k in 0..recipes().len() {
            let pairs = a.outcome(k).unwrap().counts.iter();
            for (a, b) in pairs.zip(&b.outcome(k).unwrap().counts) {
                let by_row = a.oof.as_ref().unwrap();
                let by_place: Vec<f64> = rows.iter().map(|&i| by_row[i]).collect();
                assert_eq!(bits(&by_place), bits(b.oof.as_ref().unwrap()));
                assert_eq!(bits(&a.fold_rmse), bits(&b.fold_rmse));
                let (a, b) = (a.result.as_ref().unwrap(), b.result.as_ref().unwrap());
                assert_eq!(a.rmsec.to_bits(), b.rmsec.to_bits());
                near(a.rmsecv, b.rmsecv);
                near(a.r2_cv, b.r2_cv);
                near(a.slope_cv, b.slope_cv);
            }
            let pairs = c.class_outcome(k).unwrap().counts.iter();
            for (a, b) in pairs.zip(&d.class_outcome(k).unwrap().counts) {
                let by_row = a.oof.as_ref().unwrap();
                let by_place: Vec<usize> = rows.iter().map(|&i| by_row[i]).collect();
                assert_eq!(&by_place, b.oof.as_ref().unwrap());
                assert_eq!(bits(&a.fold_errors), bits(&b.fold_errors));
                let (a, b) = (a.result.as_ref().unwrap(), b.result.as_ref().unwrap());
                near(a.balanced_error_cv, b.balanced_error_cv);
                near(a.rmsecv, b.rmsecv);
            }
        }
    }
}

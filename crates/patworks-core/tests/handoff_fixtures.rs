//! Known-answer checks from the PATworks Studio handoff, Appendix A.
//!
//! A1 are hand-calculated fixtures that need no data. A2 is the beer
//! calibration the first iPad demonstration targets: SNV, full 400-2250 nm
//! axis, PLS1 with 4 latent variables, mean-centred and unscaled, the
//! supplied 40/20 split, five venetian-blind folds (row i in fold i mod 5).
//! The A2 summary values are the handoff's own independent reference (PLS1 by
//! successive deflation in NumPy), given to ten decimals; the row-level
//! predictions are compared at full precision in tests/fixtures/handoff_reference.json.

mod common;

use common::{flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::splits::SplitMethod;
use patworks_core::{cross_validate_pls, make_fold_ids, metrics, snv, Mat, Pls};

// ------------------------------------------------------------------ A1

#[test]
fn a1_layout_and_snv_cell_by_cell() {
    // Row-major 2 x 3 with values 1..6: check individual cells, because two
    // identical wrong transposes would still round-trip.
    let x = Mat::new(2, 3, vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0]).unwrap();
    assert_eq!((x.get(0, 2), x.get(1, 0)), (3.0, 4.0));
    let s = snv(&x).unwrap();
    let r = 1.5f64.sqrt();
    for i in 0..2 {
        for (j, expected) in [-r, 0.0, r].into_iter().enumerate() {
            assert!(
                (s.get(i, j) - expected).abs() < 1e-15,
                "SNV cell ({i}, {j})"
            );
        }
    }
    // Column means subtracted: [-1.5, -1.5, -1.5] and [1.5, 1.5, 1.5].
    let means = x.column_means();
    for i in 0..2 {
        for j in 0..3 {
            let expected = if i == 0 { -1.5 } else { 1.5 };
            assert_eq!(x.get(i, j) - means[j], expected);
        }
    }
}

#[test]
fn a1_flat_spectrum_is_nan_not_zero() {
    // PATworks returns NaN (with a warning) for a flat spectrum. It must stay
    // observable rather than silently become zeros.
    let x = Mat::new(2, 3, vec![1.0, 2.0, 3.0, 2.0, 2.0, 2.0]).unwrap();
    let s = snv(&x).unwrap();
    assert!(s.row(0).iter().all(|v| v.is_finite()));
    assert!(s.row(1).iter().all(|v| v.is_nan()));
    assert_eq!(patworks_core::snv::count_flat_spectra(&x), 1);
}

#[test]
fn a1_r2_is_not_squared_correlation() {
    let y = [1.0, 2.0, 3.0];
    let p = [2.0, 3.0, 4.0];
    assert_eq!(metrics::bias(&y, &p), 1.0);
    assert_eq!(metrics::rmse(&y, &p), 1.0);
    assert!((metrics::r2(&y, &p) + 0.5).abs() < 1e-15);
}

#[test]
fn a1_centring_is_learned_from_training_rows_only() {
    // One feature fitted on [1, 3]: the learned mean is 2.
    let x = Mat::new(2, 1, vec![1.0, 3.0]).unwrap();
    let model = Pls::fit(&x, &[1.0, 3.0], 1, false).unwrap();
    assert_eq!(model.x_mean, vec![2.0]);
    // A held-out value of 12 is centred with the training mean: 12 - 2 = 10,
    // so with slope 1 it predicts 2 + 10 = 12, whatever the held-out
    // reference value is.
    let held_out = Mat::new(1, 1, vec![12.0]).unwrap();
    assert!((model.predict(&held_out).unwrap()[0] - 12.0).abs() < 1e-12);
}

// ------------------------------------------------------------------ A2

struct Prepared {
    x: Mat,
    y: Vec<f64>,
    x_test: Mat,
    y_test: Vec<f64>,
}

fn beer_snv() -> Prepared {
    let data = load_beer();
    Prepared {
        x: snv(&matrix(&data["calibration"]["X"])).unwrap(),
        y: flat(&data["calibration"]["y"]),
        x_test: snv(&matrix(&data["test"]["X"])).unwrap(),
        y_test: flat(&data["test"]["y"]),
    }
}

#[test]
fn a2_beer_snv_pls4_matches_the_handoff_reference() {
    let b = beer_snv();
    assert_eq!((b.x.rows, b.x.cols, b.x_test.rows), (40, 926, 20));
    let model = Pls::fit(&b.x, &b.y, 4, false).unwrap();
    let prediction = model.predict(&b.x_test).unwrap();
    let error: Vec<f64> = prediction
        .iter()
        .zip(&b.y_test)
        .map(|(p, y)| p - y)
        .collect();
    let sse: f64 = error.iter().map(|e| e * e).sum();

    let folds = make_fold_ids(40, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
    assert_eq!(folds, (0..40).map(|i| i % 5).collect::<Vec<_>>());
    let cv = cross_validate_pls(&b.x, &b.y, &folds, 4, false).unwrap();

    let observed = [
        cv.rmsecv[3],
        metrics::rmse(&b.y_test, &prediction),
        metrics::bias(&b.y_test, &prediction),
        metrics::r2(&b.y_test, &prediction),
        (error[0] * error[0] + error[1] * error[1]) / sse,
        prediction[0],
        prediction[1],
    ];
    let expected = [
        1.1864142820,
        0.7921665930,
        0.0042708778,
        0.8946486220,
        0.7031955304,
        6.3140472843,
        9.2669280787,
    ];
    for (name, (o, e)) in [
        "RMSECV",
        "RMSEP",
        "bias",
        "R2",
        "share of first two",
        "prediction 1",
        "prediction 2",
    ]
    .iter()
    .zip(observed.iter().zip(expected))
    {
        // The handoff rounds to ten decimals; 1e-9 allows for that rounding only.
        assert!((o - e).abs() < 1e-9, "{name}: {o} vs {e}");
    }
}

#[test]
fn a2_row_level_predictions_match_the_independent_oracle() {
    let b = beer_snv();
    let reference = load("handoff_reference.json");
    let beer = &reference["beer"];

    let model = Pls::fit(&b.x, &b.y, 4, false).unwrap();
    let prediction = model.predict(&b.x_test).unwrap();
    let worst_test = max_abs_diff(&prediction, &flat(&beer["testPredictions"]));

    let folds = make_fold_ids(40, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
    let expected_folds: Vec<usize> = flat(&beer["foldIds"]).iter().map(|v| *v as usize).collect();
    assert_eq!(folds, expected_folds, "fold membership");
    let cv = cross_validate_pls(&b.x, &b.y, &folds, 4, false).unwrap();
    let worst_cv = max_abs_diff(
        cv.out_of_fold_predictions.row(3),
        &flat(&beer["outOfFoldPredictions"]),
    );

    println!(
        "beer SNV-PLS4: test predictions {worst_test:.2e}, out-of-fold {worst_cv:.2e} % Plato"
    );
    assert!(
        worst_test < 1e-10,
        "test predictions differ by {worst_test:e}"
    );
    assert!(
        worst_cv < 1e-10,
        "out-of-fold predictions differ by {worst_cv:e}"
    );
}

#[test]
fn a2_held_out_responses_cannot_reach_their_own_predictions() {
    // Changing the reference values of the rows held out in fold j must not
    // change their out-of-fold predictions, but must change the predictions
    // of the other folds (which trained on them): otherwise the check could
    // not fail.
    let b = beer_snv();
    let folds = make_fold_ids(40, SplitMethod::Venetian { block_size: 1 }, 5).unwrap();
    let before = cross_validate_pls(&b.x, &b.y, &folds, 4, false).unwrap();
    for fold in 0..5 {
        let mut y = b.y.clone();
        for (i, f) in folds.iter().enumerate() {
            if *f == fold {
                y[i] += 100.0;
            }
        }
        let after = cross_validate_pls(&b.x, &y, &folds, 4, false).unwrap();
        for (i, f) in folds.iter().enumerate() {
            let same =
                before.out_of_fold_predictions.get(3, i) == after.out_of_fold_predictions.get(3, i);
            if *f == fold {
                assert!(same, "row {i} saw its own reference value");
            } else {
                assert!(!same, "row {i} did not see the changed training references");
            }
        }
    }
}

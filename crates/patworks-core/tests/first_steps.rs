//! Leading steps that treat every spectrum by itself are applied once to all
//! rows (`SplitChain`): the numbers of a cross-validation are those of every
//! fold fitted by hand with all steps, to the bit, and the smoothers run once.

use patworks_core::cv::CvModel;
use patworks_core::json::Value;
use patworks_core::pls::Pls;
use patworks_core::smoothers::rows_smoothed;
use patworks_core::supervised_pipeline::{cross_validate_chain, Chain};
use patworks_core::Mat;

const N: usize = 24;
const P: usize = 30;

fn random(state: &mut u32) -> f64 {
    *state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    f64::from(*state >> 8) / f64::from(1u32 << 24)
}

/// Two bands on a sloping background, with noise.
fn study() -> (Mat, Vec<f64>, Vec<f64>) {
    let mut state = 7;
    let mut x = Vec::new();
    let mut y = Vec::new();
    for _ in 0..N {
        let (a, b, slope) = (
            random(&mut state),
            random(&mut state),
            random(&mut state) / 40.0,
        );
        for j in 0..P {
            let band = |at: f64, width: f64| (-((j as f64 - at) / width).powi(2)).exp();
            x.push(
                1.0 + a * band(9.0, 3.0)
                    + b * band(18.0, 5.0)
                    + slope * j as f64
                    + 0.01 * random(&mut state),
            );
        }
        y.push(2.0 * a + 0.3 * b);
    }
    let axis = (0..P).map(|j| 1000.0 + 5.0 * j as f64).collect();
    (Mat::new(N, P, x).unwrap(), y, axis)
}

fn chain(steps: &[&str]) -> Chain {
    Chain::from_json(&Value::parse(&format!("[{}]", steps.join(","))).unwrap()).unwrap()
}

const ALONE: [&str; 11] = [
    r#"{"step":"SNV"}"#,
    r#"{"step":"SavGol","window":7,"polyOrder":2,"derivative":1}"#,
    r#"{"step":"MeanFilter"}"#,
    r#"{"step":"LOWESSSmoother","span":0.3}"#,
    r#"{"step":"GaussianSmoother","sigma":15}"#,
    r#"{"step":"SNIPBaseline"}"#,
    r#"{"step":"SplineBaseline"}"#,
    r#"{"step":"TopHatBaseline"}"#,
    r#"{"step":"WaveletDenoiser"}"#,
    r#"{"step":"PSplineSmoother","numKnots":10}"#,
    r#"{"step":"BEADS","cutoff":0.05,"maxIterations":4}"#,
];
const LEARNING: [&str; 7] = [
    r#"{"step":"MeanCenter"}"#,
    r#"{"step":"StandardScaler"}"#,
    r#"{"step":"MSC"}"#,
    r#"{"step":"EISC"}"#,
    r#"{"step":"VSN","NumCouples":8,"NumIterations":12}"#,
    r#"{"step":"OSC"}"#,
    r#"{"step":"SPASelector","numVariables":6}"#,
];

/// Whether the engine counts its rows: all of `ALONE` but the plain steps,
/// and the two of `LEARNING` of the same family.
fn is_smoother(step: &str) -> bool {
    ALONE.iter().position(|s| *s == step).is_some_and(|k| k > 2)
        || ["EISC", "VSN"].iter().any(|name| step.contains(name))
}

#[test]
fn a_cross_validation_is_every_fold_by_hand() {
    let (x, y, axis) = study();
    let folds: Vec<usize> = (0..N).map(|i| i % 4).collect();
    let mut state = 11;
    let mut pick = |list: &[&'static str]| list[(random(&mut state) * list.len() as f64) as usize];
    let mut refused = 0;
    for case in 0..60 {
        let first: Vec<&str> = (0..case % 4).map(|_| pick(&ALONE)).collect();
        let mut steps = first.clone();
        if case % 5 > 0 {
            steps.push(pick(&LEARNING));
            steps.push(pick(&ALONE)); // stays in the folds
        }
        let behind = steps[first.len()..].iter().filter(|s| is_smoother(s)).count();
        let once = first.iter().filter(|s| is_smoother(s)).count();
        let chain = chain(&steps);
        let model = CvModel::Pls { scale: false };
        let before = rows_smoothed();
        let cv = cross_validate_chain(&x, &y, Some(&axis), &chain, &folds, &model, 2);
        let smoothed = rows_smoothed() - before;
        let by_hand = || -> patworks_core::Result<Mat> {
            let mut out = Mat::zeros(2, N);
            for f in 0..4 {
                let rows = |held: bool| -> Vec<usize> {
                    (0..N).filter(|i| (i % 4 == f) == held).collect()
                };
                let (train, test) = (rows(false), rows(true));
                let y: Vec<f64> = train.iter().map(|&i| y[i]).collect();
                let (fitted, z) = chain.fit_transform(&x.select_rows(&train), &y, Some(&axis))?;
                let held = Pls::fit(&z, &y, 2, false)?
                    .predict_all_components(&fitted.transform(&x.select_rows(&test))?)?;
                for a in 0..2 {
                    for (k, &i) in test.iter().enumerate() {
                        out.data[a * N + i] = held.data[a * test.len() + k];
                    }
                }
            }
            Ok(out)
        };
        let hand = match by_hand() {
            Ok(hand) => hand,
            // (A baseline can leave nothing on the variables that SPA keeps.)
            Err(e) => {
                assert_eq!(cv.unwrap_err().id, e.id, "{steps:?}");
                refused += 1;
                continue;
            }
        };
        let bits = |m: &Mat| m.data.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
        let cv = cv.unwrap_or_else(|e| panic!("{steps:?}: {}", e.message));
        assert_eq!(bits(&cv.out_of_fold_predictions), bits(&hand), "{steps:?}");
        // The leading ones once; one behind a step that learns in each of the
        // four folds and in the fit on all rows (RMSEC), which passes them once more.
        assert_eq!(smoothed % N, 0, "{steps:?}");
        if behind == 0 {
            assert_eq!(smoothed, once * N, "{steps:?}");
        } else {
            assert!(smoothed >= (once + 5 * behind) * N, "{steps:?}: {smoothed}");
        }
    }
    assert!(refused < 6, "{refused} refused");
}

#[test]
fn a_failing_spectrum_fails_in_its_fold() {
    let (mut x, y, axis) = study();
    x.data[5 * P..6 * P].fill(1.0);
    let folds: Vec<usize> = (0..N).map(|i| i % 4).collect();
    let model = CvModel::Pls { scale: false };
    // SNV behind a smoother: a constant spectrum stays one, and is named as
    // the row it is in the whole data.
    let chain = chain(&[ALONE[7], ALONE[0]]);
    let error = cross_validate_chain(&x, &y, Some(&axis), &chain, &folds, &model, 2).unwrap_err();
    assert_eq!(error.id, "patworks:preprocessing:FlatSpectrum");
    assert!(error.message.contains("row 5"), "{}", error.message);
}

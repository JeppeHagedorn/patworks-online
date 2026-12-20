//! PATworks' own test cases for the augmentation stream, the augmenters,
//! MultiwayPCA and the DOE numerics, as transcribed into
//! `augment_patworks.json` by tools/extract_augment_fixtures.py (inputs,
//! tolerances and error ids of RandomStateTest, AugmentationTest,
//! MultiwayExpansionTest, DOEResponseSurfaceTest, DOEDesirabilityTest and
//! ASCATest). The cases that need the JavaScript API (FactorSchema coding,
//! FeatureSchema, joinSpectra, the shared global stream, augment()) are run
//! by tools/check_augment.mjs.

mod common;

use common::{flat, load, matrix, max_abs_diff};
use patworks_core::augment::{Augmenter, RandomState};
use patworks_core::doe::{self, Factor, FactorKind, Goal, Model, ResponseSurface};
use patworks_core::json::Value as Json;
use patworks_core::multiway::MultiwayPca;
use patworks_core::Mat;

fn augmenter(op: &str, options: &str) -> Augmenter {
    Augmenter::from_json(&Json::parse(&format!("{{\"op\":\"{op}\"{options}}}")).unwrap()).unwrap()
}

fn mean(v: &[f64]) -> f64 {
    v.iter().sum::<f64>() / v.len() as f64
}

fn sd(v: &[f64]) -> f64 {
    let m = mean(v);
    (v.iter().map(|x| (x - m) * (x - m)).sum::<f64>() / (v.len() - 1) as f64).sqrt()
}

#[test]
fn random_state_contracts() {
    let p = load("augment_patworks.json");
    let c = &p["randomState"];
    // Moments (continuousMomentsMatchTheirDistributions).
    let m = &c["moments"];
    let n = m["n"].as_f64().unwrap() as usize;
    let mut s = RandomState::new(m["seed"].as_f64().unwrap() as u32);
    let normal = s.normal(3.0, 2.0, n).unwrap();
    assert!((mean(&normal) - 3.0).abs() <= m["meanAbsTol"].as_f64().unwrap());
    assert!((sd(&normal) - 2.0).abs() <= 0.01 * 2.0);
    let e = s.exponential(1.5, n).unwrap();
    assert!(
        e.iter().all(|&v| v > 0.0)
            && (mean(&e) - 1.5).abs() <= m["exponentialAbsTol"].as_f64().unwrap()
    );
    // Poisson on both sampler branches.
    let pm = &c["poissonMoments"];
    let n = pm["n"].as_f64().unwrap() as usize;
    let mut s = RandomState::new(pm["seed"].as_f64().unwrap() as u32);
    for rate in flat(&pm["rates"]) {
        let counts = s.poisson(&vec![rate; n]).unwrap();
        assert!(counts.iter().all(|&v| v >= 0.0 && v.fract() == 0.0));
        assert!(
            (mean(&counts) - rate).abs() <= 5.0 * (rate / n as f64).sqrt(),
            "rate {rate}"
        );
        assert!(
            (sd(&counts).powi(2) - rate).abs() <= 0.05 * rate,
            "rate {rate}: variance"
        );
    }
    // Singleton ranges and zero rates draw nothing; errors leave the stream.
    let mut s = RandomState::new(1);
    let before = s.words();
    assert_eq!(s.randint(5.0, 6.0, 6).unwrap(), vec![5.0; 6]);
    assert_eq!(s.poisson(&[0.0; 6]).unwrap(), vec![0.0; 6]);
    assert_eq!(
        s.normal(0.0, -1.0, 1).unwrap_err().id,
        "MATLAB:validators:mustBeNonnegative"
    );
    assert_eq!(
        s.uniform(2.0, 1.0, 1).unwrap_err().id,
        "patworks:augmentation:InvalidRandomBounds"
    );
    assert_eq!(
        s.randint(3.0, 3.0, 1).unwrap_err().id,
        "patworks:augmentation:InvalidRandomBounds"
    );
    assert_eq!(s.words(), before);
    // A saved stream continues exact mixed draws.
    let sv = &c["savedStream"];
    let mut s = RandomState::new(sv["seed"].as_f64().unwrap() as u32);
    s.normal(0.0, 1.0, 3).unwrap();
    let saved = s.words();
    let rates = flat(&sv["ratesColumnMajor"]);
    let p1 = s.poisson(&rates).unwrap();
    let i1 = s.randint(-5.0, 8.0, 10).unwrap();
    let mut t = RandomState::from_words(&saved).unwrap();
    assert_eq!(t.poisson(&rates).unwrap(), p1);
    assert_eq!(t.randint(-5.0, 8.0, 10).unwrap(), i1);
    assert_eq!(t.words(), s.words());
    let mut bad = saved.clone();
    bad[624] = 700;
    assert_eq!(
        RandomState::from_words(&bad).err().unwrap().id,
        "patworks:augmentation:InvalidRandomState"
    );
}

#[test]
fn augmenters_are_seeded_and_keep_their_contracts() {
    let p = load("augment_patworks.json");
    let c = &p["augmentation"];
    let x = matrix(&c["reproducible"]["X"]);
    for spec in c["reproducible"]["augmenters"].as_array().unwrap() {
        let mut options = spec[1].as_object().unwrap().clone();
        options.insert("op".into(), spec[0].clone());
        let a = Augmenter::from_json(
            &Json::parse(&serde_json::Value::Object(options).to_string()).unwrap(),
        )
        .unwrap();
        let first = a.transform(&x, &mut RandomState::new(2300)).unwrap();
        let second = a.transform(&x, &mut RandomState::new(2300)).unwrap();
        let other = a.transform(&x, &mut RandomState::new(2301)).unwrap();
        assert!(
            first.is_finite() && first.data == second.data && first.data != other.data,
            "{spec}"
        );
    }
    // Gaussian spread (gaussianNoiseHasTheRequestedSpread).
    let g = augmenter("AddNoise", ",\"Scale\":0.3")
        .transform(&Mat::zeros(200, 500), &mut RandomState::new(8))
        .unwrap();
    assert!(
        mean(&g.data).abs() <= 5.0 * 0.3 / (1e5f64).sqrt()
            && (sd(&g.data) - 0.3).abs() <= 0.01 * 0.3
    );
    // Zero shifts are the identity in every mode; zero widths too.
    let line = Mat::new(1, 9, (1..=9).map(f64::from).collect()).unwrap();
    for mode in ["linear", "zeros", "constant", "extend", "mirror"] {
        let a = augmenter(
            "FractionalShift",
            &format!(",\"PaddingMode\":\"{mode}\",\"PadValue\":30"),
        );
        let out = a.transform(&line, &mut RandomState::new(1)).unwrap();
        assert!(max_abs_diff(&out.data, &line.data) <= 1e-12, "{mode}");
    }
    let z = matrix(&c["zeroSigma"]["X"]);
    let mut s = RandomState::new(42);
    let out = augmenter("GaussianBroadening", ",\"Sigma\":0")
        .transform(&z, &mut s)
        .unwrap();
    let mut expected = RandomState::new(42);
    expected.uniform(0.0, 0.0, 2).unwrap();
    assert!(out.data == z.data && s.words() == expected.words());
    // Poisson noise of negative spectra is refused before drawing.
    let mut s = RandomState::new(42);
    let before = s.words();
    let err = augmenter("AddNoise", ",\"Distribution\":\"poisson\"")
        .transform(&Mat::new(1, 3, vec![1.0, -1.0, 3.0]).unwrap(), &mut s)
        .unwrap_err();
    assert_eq!(err.id, "MATLAB:validators:mustBeNonnegative");
    assert_eq!(s.words(), before);
}

#[test]
fn multiway_pca_matches_the_explicit_unfolding() {
    let p = load("augment_patworks.json");
    let c = &p["multiway"];
    for m in c["modes"].as_array().unwrap() {
        let shape: Vec<usize> = flat(&m["shape"]).iter().map(|&d| d as usize).collect();
        let mode = m["sampleMode"].as_f64().unwrap() as usize;
        let data = flat(&m["data"]);
        let fitted = MultiwayPca::fit(&data, &shape, 2, mode).unwrap();
        let scores = fitted.transform(&data, &shape).unwrap();
        let c_ = &fitted.pca.components;
        let mut projection = Vec::new();
        for i in 0..scores.rows {
            for j in 0..c_.cols {
                projection.push((0..2).map(|a| scores.get(i, a) * c_.get(a, j)).sum());
            }
        }
        assert!(
            max_abs_diff(&projection, &flat(&m["projection"])) <= 2e-10,
            "mode {mode}"
        );
        assert!(
            max_abs_diff(
                &fitted.pca.explained_variance,
                &flat(&m["explainedVariance"])
            ) <= 2e-11
        );
        let (rebuilt, rshape) = fitted.inverse_transform(&scores).unwrap();
        assert_eq!(rshape, shape);
        let again = fitted.transform(&rebuilt, &rshape).unwrap();
        assert!(max_abs_diff(&again.data, &scores.data) <= 2e-10);
        assert!(max_abs_diff(&fitted.pca.mean, &flat(&m["mean"])) <= 2e-13);
    }
    let m = &c["modes"][1];
    let shape: Vec<usize> = flat(&m["shape"]).iter().map(|&d| d as usize).collect();
    let fitted = MultiwayPca::fit(&flat(&m["data"]), &shape, 2, 3).unwrap();
    let one = &c["oneBatch"];
    let oshape: Vec<usize> = flat(&one["shape"]).iter().map(|&d| d as usize).collect();
    let scores = fitted.transform(&flat(&one["data"]), &oshape).unwrap();
    assert_eq!((scores.rows, scores.cols), (1, 2));
    assert_eq!(fitted.inverse_transform(&scores).unwrap().1, vec![4, 3, 1]);
    assert_eq!(
        fitted.transform(&[1.0; 30], &[3, 5, 2]).unwrap_err().id,
        "patworks:multiway:TensorShapeMismatch"
    );
}

#[test]
fn doe_hand_cases() {
    let continuous = |name: &str| Factor {
        name: name.into(),
        kind: FactorKind::Continuous,
    };
    // interactionsMatchIndependentKnownColumns (coded settings).
    let z = Mat::new(4, 2, vec![-1.0, -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, 1.0]).unwrap();
    let m = doe::model_matrix(
        &z,
        &[continuous("Temperature"), continuous("pH")],
        Model::Interactions,
        None,
    )
    .unwrap();
    assert_eq!(
        m.matrix.data,
        vec![1.0, -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0, 1.0, 1.0, 1.0]
    );
    assert_eq!(
        m.term_names,
        ["Intercept", "Temperature", "pH", "Temperature:pH"]
    );
    // categoryModelUsesTreatmentIndicators.
    let cat = Factor {
        name: "Catalyst".into(),
        kind: FactorKind::Categorical(vec!["A".into(), "B".into(), "C".into()]),
    };
    let m = doe::model_matrix(
        &Mat::new(3, 1, vec![1.0, 2.0, 3.0]).unwrap(),
        &[cat],
        Model::Linear,
        None,
    )
    .unwrap();
    assert_eq!(
        m.matrix.data,
        vec![1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 1.0]
    );
    assert_eq!(m.basis_names, ["Catalyst=B", "Catalyst=C"]);
    // meanAndPredictionIntervalsUseStudentTAndResidualDof.
    let dose = Mat::new(6, 1, vec![-1.0, -1.0, 0.0, 0.0, 1.0, 1.0]).unwrap();
    let c = doe::model_matrix(&dose, &[continuous("Dose")], Model::Linear, None)
        .unwrap()
        .matrix;
    let fit = ResponseSurface::fit(
        &c,
        &Mat::new(6, 1, vec![-2.0, 0.0, 0.0, 2.0, 2.0, 4.0]).unwrap(),
    )
    .unwrap();
    let p = fit
        .predict(&Mat::new(1, 2, vec![1.0, 0.0]).unwrap(), 0.95, false)
        .unwrap();
    let half = 2.7764451051977987 * (1.5f64 / 6.0).sqrt();
    assert!((p.prediction.data[0] - 1.0).abs() <= 1e-12);
    assert!(
        (p.lower.data[0] - (1.0 - half)).abs() <= 1e-10
            && (p.upper.data[0] - (1.0 + half)).abs() <= 1e-10
    );
    // rankAndPredictionVarianceAreExplicit: the 2^2 factorial, linear.
    let f = Mat::new(
        4,
        3,
        vec![
            1.0, -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, -1.0, 1.0, 1.0, 1.0, 1.0,
        ],
    )
    .unwrap();
    let d =
        doe::design_diagnostics(&f, Some(&Mat::new(1, 3, vec![1.0, 0.0, 0.0]).unwrap())).unwrap();
    assert_eq!((d.rank, d.num_terms, d.alias_directions.cols), (3, 3, 0));
    assert!((d.prediction_variance[0] - 0.25).abs() <= 1e-12);
    // saturatedFitHasNoFabricatedUncertainty.
    let s = ResponseSurface::fit(
        &Mat::new(2, 2, vec![1.0, -1.0, 1.0, 1.0]).unwrap(),
        &Mat::new(2, 1, vec![2.0, 4.0]).unwrap(),
    )
    .unwrap();
    let p = s
        .predict(&Mat::new(1, 2, vec![1.0, 0.0]).unwrap(), 0.95, false)
        .unwrap();
    assert!(
        (p.prediction.data[0] - 3.0).abs() <= 1e-12
            && p.lower.data[0].is_nan()
            && !p.uncertainty_defined
    );
    // maximizeAndMinimizeUseKnownBoundedGeometricMean, targetAndImportanceHaveExplicitMeaning.
    let (o, i) = doe::desirability(
        &Mat::new(3, 2, vec![0.0, 0.0, 5.0, 5.0, 10.0, 10.0]).unwrap(),
        &[Goal::Maximize, Goal::Minimize],
        &[[0.0, 10.0]; 2],
        &[1.0; 2],
        &[1.0; 2],
    )
    .unwrap();
    assert!(
        max_abs_diff(&o, &[0.0, 0.5, 0.0]) <= 1e-14
            && max_abs_diff(&i.data, &[0.0, 1.0, 0.5, 0.5, 1.0, 0.0]) <= 1e-14
    );
    let (o, _) = doe::desirability(
        &Mat::new(3, 2, vec![2.0, 5.0, 4.0, 5.0, 6.0, 5.0]).unwrap(),
        &[Goal::Target(4.0), Goal::Maximize],
        &[[2.0, 6.0], [0.0, 10.0]],
        &[1.0; 2],
        &[1.0, 3.0],
    )
    .unwrap();
    assert!(max_abs_diff(&o, &[0.0, 0.5f64.powf(0.75), 0.0]) <= 1e-14);
    assert_eq!(
        doe::desirability(
            &Mat::new(1, 1, vec![5.0]).unwrap(),
            &[Goal::Target(12.0)],
            &[[0.0, 10.0]],
            &[1.0],
            &[1.0]
        )
        .unwrap_err()
        .id,
        "patworks:doe:DesirabilitySettings"
    );
}

#[test]
fn asca_hand_cases() {
    let p = load("augment_patworks.json");
    let c = &p["doe"]["asca"][0];
    let x = matrix(&c["X"]);
    let code = |key: &str| -> Vec<usize> {
        flat(&c["design"][key])
            .iter()
            .map(|&v| usize::from(v > 0.0))
            .collect()
    };
    let a = doe::asca(
        &x,
        &[code("Instrument"), code("Temperature")],
        &[2, 2],
        2,
        false,
    )
    .unwrap();
    let ss: Vec<f64> = a.effects.iter().map(|e| e.sum_squares).collect();
    assert!(max_abs_diff(&ss, &flat(&c["sumSquares"])) <= 1e-12);
    let df: Vec<f64> = a.effects.iter().map(|e| e.df as f64).collect();
    assert_eq!(df, flat(&c["df"]));
    assert!(a.effects.iter().all(|e| e.num_components == 1));
    // Unequal replication, zero effects.
    assert_eq!(
        doe::asca(
            &Mat::new(4, 1, vec![1.0, 2.0, 3.0, 4.0]).unwrap(),
            &[vec![0, 0, 1, 1], vec![0, 0, 1, 1]],
            &[2, 2],
            2,
            false
        )
        .unwrap_err()
        .id,
        "patworks:doe:ASCABalance"
    );
    let z = doe::asca(
        &Mat::new(2, 2, vec![2.0; 4]).unwrap(),
        &[vec![0, 1]],
        &[2],
        2,
        false,
    )
    .unwrap();
    assert!(z
        .effects
        .iter()
        .all(|e| e.fraction_of_total.is_nan() && e.num_components == 0));
    assert_eq!(z.effects[1].df, 0);
}

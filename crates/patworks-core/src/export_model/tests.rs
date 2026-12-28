use super::*;
use crate::class_metrics::Labels;
use crate::mt19937::Mt19937;
use crate::preprocess::portable::{decode, encode};
use crate::regressors::kernel::{KernelKind, KernelSpec};
use crate::regressors::lssvm::{Lssvm, LssvmOptions};
use crate::supervised_pipeline::{Chain, FittedChain};
use crate::svm::svmda::{Penalty, Svmda, SvmdaOptions};
use crate::svm::svr::{Svr, SvrOptions, Tube};
use crate::svm::MachineOptions;
use crate::{mlr::Mlr, pcr::Pcr, Pls2Options, RegressionOptions};

/// 24 spectra of 40 variables: two bands, a sloping baseline, scatter, noise.
fn data() -> (Mat, Vec<f64>, Vec<usize>) {
    let mut rng = Mt19937::matlab(17);
    let (n, p) = (24, 40);
    let mut x = Mat::zeros(n, p);
    let mut y = Vec::new();
    for i in 0..n {
        let (a, b, gain, slope) = (rng.rand(), rng.rand(), 0.8 + 0.4 * rng.rand(), rng.rand());
        for j in 0..p {
            let t = j as f64 / 39.0;
            let band = |c: f64| (-((t - c) / 0.12).powi(2)).exp();
            x.data[i * p + j] =
                gain * (0.5 + a * band(0.3) + b * band(0.7) + 0.2 * slope * t) + 1e-3 * rng.rand();
        }
        y.push(3.0 + 2.0 * a - b);
    }
    (x, y, (0..n).map(|i| i % 4).collect())
}

fn fit(json: &str, x: &Mat, y: &[f64], groups: &[usize]) -> (FittedChain, Mat) {
    let chain = Chain::from_json(&Value::parse(json).unwrap()).unwrap();
    let axis: Vec<f64> = (0..x.cols).map(|j| 900.0 + 5.0 * j as f64).collect();
    chain
        .fit_transform_grouped(x, y, Some(&axis), Some(groups))
        .unwrap()
}

fn program(chain: &FittedChain, model: Final) -> Program {
    let mut stages = chain.portable_stages().unwrap();
    stages.extend(model_stages(model).unwrap());
    assert_eq!(decode(&encode(&stages)).unwrap(), stages);
    Program::new(chain.columns_in, stages).unwrap()
}

const PARAMETRIC: LimitMethod = LimitMethod::Parametric;

const CHAINS: &[&str] = &[
    "[]",
    r#"[{"step":"SNV"}]"#,
    r#"[{"step":"MSC"}]"#,
    r#"[{"step":"MeanCenter"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"ParetoScaler"}]"#,
    r#"[{"step":"VastScaler"}]"#,
    r#"[{"step":"BlockScaler","VariableGroups":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2]}]"#,
    r#"[{"step":"GroupCenter","Mode":"centroid","PooledScale":true}]"#,
    r#"[{"step":"SavGol","window":9,"polyOrder":2,"derivative":1}]"#,
    r#"[{"step":"SavGol","window":7,"polyOrder":3,"derivative":0},{"step":"SNV"}]"#,
    r#"[{"step":"SavGol","window":6,"polyOrder":2,"derivative":2,"paddingMode":"mirror"}]"#,
    r#"[{"step":"SavGol","window":5,"polyOrder":2,"derivative":0,"paddingMode":"wrap"}]"#,
    r#"[{"step":"NorrisWilliamsDerivative","window":5,"gapSize":5,"derivative":1}]"#,
    r#"[{"step":"NorrisWilliamsDerivative","window":3,"gapSize":5,"derivative":2,"paddingMode":"constant"}]"#,
    r#"[{"step":"SavGol","window":9,"polyOrder":2,"derivative":1,"paddingMode":"mirror"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"NorrisWilliamsDerivative","window":4,"gapSize":5,"derivative":1,"paddingMode":"reflect"},{"step":"SNV"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"MeanFilter","window":4,"paddingMode":"reflect"},{"step":"MSC"}]"#,
    r#"[{"step":"EMSC"}]"#,
    r#"[{"step":"PolynomialBaseline","Order":2},{"step":"SNV"}]"#,
    r#"[{"step":"PolynomialBaseline","Order":2,"Indices":[2,2,17,30,39]}]"#,
    r#"[{"step":"LinearBaseline"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"ConstantBaseline","Start":3,"End":9,"PositionUnits":"index"}]"#,
    r#"[{"step":"ConstantBaseline","Start":930,"End":960,"PositionUnits":"axis"}]"#,
    r#"[{"step":"ReferenceBaseline"}]"#,
    r#"[{"step":"IndexSelector","features":[0,5,10,15,20,25]},{"step":"ReferenceBaseline","Reference":[0.5,0.1,0.2,0.4,0.3,0.6]}]"#,
    r#"[{"step":"IndexSelector","features":[0,5,10,15,20,25]},{"step":"ReferenceBaseline","Reference":[0.5,0.1,0.2,0.4,0.3,0.6],"ScaleReference":true,"Start":1,"End":5,"PositionUnits":"index"}]"#,
    r#"[{"step":"EMSC","Order":0,"Method":"median"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"EMSC","Order":1,"Weights":[0,1,1,2,1,1,0.5,1,1,1,1,0]}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"EMSC","Order":1,"Interferences":[[1,2,0,0,1,0,3,0,0,1,0,2]],"InterferentSamples":[[0,1,0,2,0,0,1,0,0,3,1,0],[1,1,0,0,0,2,0,0,1,0,0,1]]}]"#,
    r#"[{"step":"OPLSFilter","NumComponents":2}]"#,
    r#"[{"step":"SNV"},{"step":"OSC","NumComponents":2},{"step":"RangeSelector","start":920,"end":1050}]"#,
    r#"[{"step":"OSC","NumComponents":1,"Method":"fearn"},{"step":"StandardScaler"}]"#,
    r#"[{"step":"DirectOrthogonalization","NumComponents":2},{"step":"SNV"}]"#,
    r#"[{"step":"GLSW","Alpha":0.1}]"#,
    r#"[{"step":"IndexSelector","features":[3,9,14,20,31]},{"step":"EPO","NumComponents":1,"XExternal":[[1,2,0,0,1],[0,2,1,3,1],[1,1,0,2,2]]}]"#,
    r#"[{"step":"VectorNormalizer"}]"#,
    r#"[{"step":"VectorNormalizer","LNorm":1},{"step":"MeanCenter"}]"#,
    r#"[{"step":"VectorNormalizer","LNorm":40}]"#,
    r#"[{"step":"RangeNormalizer"},{"step":"SNV"}]"#,
    r#"[{"step":"RangeNormalizer","UseMin":false}]"#,
    r#"[{"step":"MinMaxScaler"}]"#,
    r#"[{"step":"SNV"},{"step":"MinMaxScaler","FeatureRange":[-1,3],"Clip":true}]"#,
    r#"[{"step":"PeakNormalizer","Point":950,"PositionUnits":"axis"}]"#,
    r#"[{"step":"BandNormalizer","Start":4,"End":19,"PositionUnits":"index"}]"#,
    r#"[{"step":"BandNormalizer","Start":930,"End":1010,"PositionUnits":"axis","Aggregation":"area","BaselineCorrection":true}]"#,
    r#"[{"step":"BandNormalizer","Start":5,"End":21,"PositionUnits":"index","BaselineCorrection":true}]"#,
    r#"[{"step":"SubsetSNV","Variables":[2,3,4,9,17,30,31]}]"#,
    r#"[{"step":"SubsetSNV","ZeroScale":"zero"},{"step":"MeanCenter"}]"#,
    r#"[{"step":"CenteredVectorNormalizer","Variables":[2,3,4,9,17,30,31]}]"#,
    r#"[{"step":"PQN"}]"#,
    r#"[{"step":"PQN","InitialNormalization":"none","Variables":[2,3,4,9,17,31]}]"#,
    r#"[{"step":"RNV"}]"#,
    r#"[{"step":"SNV"},{"step":"RNV","Percentile":43,"Epsilon":0.01}]"#,
    r#"[{"step":"IntensityConverter"}]"#,
    r#"[{"step":"IntensityConverter","InputUnit":"transmittance","OutputUnit":"absorbance"},{"step":"SNV"}]"#,
    r#"[{"step":"IntensityConverter","InputUnit":"reflectance","OutputUnit":"kubelka_munk"}]"#,
    r#"[{"step":"IntensityConverter","InputUnit":"kubelka_munk","OutputUnit":"reflectance"}]"#,
    r#"[{"step":"MeanCenter"},{"step":"NonNegativeClip"}]"#,
    r#"[{"step":"MeanCenter"},{"step":"NonNegativeClip","Mode":"abs"}]"#,
    r#"[{"step":"AsLS","Lambda":1000}]"#,
    r#"[{"step":"AsLS","Lambda":100,"Asymmetry":0.1,"MaxIterations":2},{"step":"SNV"}]"#,
    r#"[{"step":"AirPLS","Lambda":10}]"#,
    r#"[{"step":"ArPLS","Lambda":10,"Tolerance":0.1}]"#,
    r#"[{"step":"SNV"},{"step":"ArPLS","Lambda":10}]"#,
    r#"[{"step":"WhittakerFilter","Lambda":100},{"step":"SNV"}]"#,
    r#"[{"step":"WhittakerFilter","Lambda":"gcv","LambdaScope":"calibration","Solver":"sparse"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,20,21,30]},{"step":"WhittakerFilter","Lambda":0.5,"Weights":[1,2,0,1,1,3,0.5]}]"#,
    r#"[{"step":"GaussianSmoother","Sigma":1.5,"PositionUnits":"index"},{"step":"SNV"}]"#,
    r#"[{"step":"GaussianSmoother","Sigma":9,"Truncate":2}]"#,
    r#"[{"step":"LOWESSSmoother","Span":0.2}]"#,
    r#"[{"step":"SNV"},{"step":"LOWESSSmoother","Span":0.15,"PositionUnits":"index"}]"#,
    r#"[{"step":"ModifiedSincFilter","Window":11}]"#,
    r#"[{"step":"ModifiedSincFilter","Window":15,"N":8,"PaddingMode":"mirror"},{"step":"SNV"}]"#,
    r#"[{"step":"ModifiedSincFilter","Window":11,"N":4,"PaddingMode":"constant"}]"#,
    r#"[{"step":"ModifiedSincFilter","Window":11,"PaddingMode":"wrap"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,20,21,30]},{"step":"ModifiedSincFilter","Window":13}]"#,
    r#"[{"step":"SIMCADerivative","Window":7}]"#,
    r#"[{"step":"SIMCADerivative","Window":8},{"step":"SNV"},{"step":"RangeSelector","start":930,"end":1050}]"#,
    r#"[{"step":"PSplineSmoother","NumKnots":15,"Lambda":5}]"#,
    r#"[{"step":"SNV"},{"step":"PSplineSmoother","NumKnots":12,"Degree":2,"Order":3,"Lambda":"cv","LambdaScope":"calibration"}]"#,
    r#"[{"step":"PSplineSmoother","NumKnots":9,"Degree":1,"Order":4,"Lambda":0.5},{"step":"SNV"}]"#,
    r#"[{"step":"SplineBaseline","Indices":[1,9,20,31,38]},{"step":"StandardScaler"}]"#,
    r#"[{"step":"SplineBaseline"}]"#,
    r#"[{"step":"MedianFilter","Window":5,"PaddingMode":"reflect"},{"step":"SNV"}]"#,
    r#"[{"step":"SNV"},{"step":"MedianFilter","Window":3,"PaddingMode":"constant"}]"#,
    r#"[{"step":"HampelFilter"}]"#,
    r#"[{"step":"HampelFilter","Window":5,"Threshold":1,"MinDeviation":0.001},{"step":"SNV"}]"#,
    r#"[{"step":"SNV"},{"step":"HampelFilter","Window":9,"Threshold":2}]"#,
    r#"[{"step":"TopHatBaseline","HalfWidth":6,"PositionUnits":"index"}]"#,
    r#"[{"step":"TopHatBaseline","HalfWidth":30,"SmoothBaseline":true},{"step":"SNV"}]"#,
    r#"[{"step":"SNIPBaseline","MaxHalfWidth":9,"PositionUnits":"index"}]"#,
    r#"[{"step":"SNV"},{"step":"SNIPBaseline","MaxHalfWidth":7,"PositionUnits":"index","Decreasing":true}]"#,
    r#"[{"step":"SNIPBaseline","Transform":"lls","Decreasing":true},{"step":"SNV"}]"#,
    r#"[{"step":"RubberbandBaseline"},{"step":"SNV"}]"#,
    r#"[{"step":"SNV"},{"step":"RubberbandBaseline"},{"step":"MeanCenter"}]"#,
    r#"[{"step":"PoissonScaler"}]"#,
    r#"[{"step":"PoissonScaler","Dimension":"samples","OffsetPercent":10},{"step":"MeanCenter"}]"#,
    r#"[{"step":"OPLEC","NumComponents":2}]"#,
    r#"[{"step":"EISC"},{"step":"MeanCenter"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"EISC","Order":1,"Method":"median","ConstituentSpectra":[[1,2,0,0,1,0,3,0,0,1,0,2],[0,1,0,2,0,0,1,0,0,3,1,0]]}]"#,
    r#"[{"step":"VSN","NumCouples":20,"NumIterations":20}]"#,
    r#"[{"step":"VSN","NumCouples":20,"NumIterations":20,"NumParameters":1,"ZeroScale":"zero"},{"step":"MeanCenter"}]"#,
    r#"[{"step":"SpectralBandFeatures","Bands":[[921.5,960],[1000,1068.2],[925,1080]],"Measures":["area","height"]}]"#,
    r#"[{"step":"SpectralBandFeatures","Bands":[[935,985.5],[1000,1077]],"Measures":["position","area","height"],"BaselineCorrection":false},{"step":"StandardScaler"}]"#,
    r#"[{"step":"IModPolyBaseline"},{"step":"SNV"}]"#,
    r#"[{"step":"SNV"},{"step":"IModPolyBaseline","Order":2,"Tolerance":0.001,"MaxIterations":4}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"BackgroundFit","Background":[1,2,0,0,1,0,3,0,0,1,0,2]}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"BackgroundFit","Background":[1,2,0,0,1,0,3,0,0,1,0,2],"Baseline":"none","NonNegativeScale":false,"Asymmetry":0.2},{"step":"MeanCenter"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"BackgroundFit","Background":[1,2,0,0,1,0,3,0,0,1,0,2],"Order":0,"RemoveBaseline":false}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30,31]},{"step":"BackgroundFit","Background":[2,2,2,2,2,2,2,2,2,2,2,2],"Order":1}]"#,
    r#"[{"step":"WaveletDenoiser"},{"step":"SNV"}]"#,
    r#"[{"step":"WaveletDenoiser","Wavelet":"db4","Extension":"periodic","Level":3,"ThresholdRule":"hard","Threshold":"visu","NoiseEstimate":"level"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,7,8,20,21,22,23,30]},{"step":"WaveletDenoiser","Wavelet":"db2","Extension":"periodic","ThresholdRule":"hard"}]"#,
    r#"[{"step":"IndexSelector","features":[3,4,5,6,20,21,-1]},{"step":"SNV"}]"#,
    r#"[{"step":"FittedImputer","Strategy":"median"},{"step":"RangeSelector","start":920,"end":1050},{"step":"SNV"}]"#,
];

#[test]
fn the_exported_arithmetic_reproduces_every_supported_pipeline() {
    let (x, y, groups) = data();
    for json in CHAINS {
        let (chain, z) = fit(json, &x, &y, &groups);
        let pls = Pls::fit(&z, &y, 3, true).unwrap();
        let pcr = Pcr::fit(&z, &y, 3, RegressionOptions::default()).unwrap();
        let options = RegressionOptions {
            fit_intercept: true,
            scale: true,
        };
        let mlr = Mlr::fit(&z, &y, options).unwrap();
        for (model, expected) in [
            (Final::Pls(&pls), pls.predict(&z).unwrap()),
            (Final::Pcr(&pcr), pcr.predict(&z).unwrap()),
            (Final::Mlr(&mlr), mlr.predict(&z).unwrap()),
        ] {
            // What is taken from a few channels leaves them collinear.
            let few = [
                "Interferences",
                "ScaleReference",
                "Smoother",
                "Sinc",
                "Median",
                "Baseline",
                "EISC",
                "Background",
                "Wavelet",
            ];
            let few = few.iter().any(|name| json.contains(name));
            if few && matches!(model, Final::Mlr(_)) {
                continue;
            }
            let exported = program(&chain, model);
            for (i, e) in expected.iter().enumerate() {
                let got = exported.run(x.row(i)).unwrap()[0];
                // Sums of at most a few hundred terms on values near 1; MLR
                // on 24 rows has coefficients up to 1e3.
                assert!(
                    (got - e).abs() <= 1e-11 * (1.0 + e.abs()),
                    "{json}: {got} {e}"
                );
            }
        }
    }
}

#[test]
fn a_baseline_leaves_nothing_of_a_flat_row() {
    let (x, y, groups) = data();
    let chain = |json: &str| {
        let (chain, z) = fit(json, &x, &y, &groups);
        program(&chain, Final::Pls(&Pls::fit(&z, &y, 2, false).unwrap()))
    };
    for baseline in [
        r#"{"step":"PolynomialBaseline","Order":2}"#,
        r#"{"step":"LinearBaseline"}"#,
        r#"{"step":"ConstantBaseline"}"#,
    ] {
        let alone = chain(&format!("[{baseline}]"));
        let scatter = chain(&format!("[{baseline},{{\"step\":\"SNV\"}}]"));
        for level in [0.0, 0.1, 1.0 / 3.0, 1234.567, 65535.0] {
            let row = [level; 40];
            // All zeros reach the model; SNV has no contrast to divide by.
            let zeros = apply(&alone.stages[1..], vec![0.0; 40], &mut None);
            assert_eq!(alone.run(&row), zeros, "{baseline} {level}");
            assert_eq!(scatter.run(&row), None, "{baseline} {level}");
        }
        assert!(scatter.python(None).contains("def _project("));
    }
    // The ends of the line are exactly 0, whatever the rounding.
    let line = chain(r#"[{"step":"LinearBaseline"}]"#);
    for i in 0..x.rows {
        let row = apply(&line.stages[..2], x.row(i).to_vec(), &mut None).unwrap();
        assert!(row[0] == 0.0 && row[39] == 0.0 && row[20] != 0.0);
    }
    let ends = [
        Stage::Project {
            weights: vec![1.0; 6],
            loadings: vec![1.0; 3],
        },
        Stage::Linear {
            bias: vec![0.0],
            gain: vec![1.0],
            coef: vec![1.0; 3],
        },
    ];
    assert!(Program::new(3, ends.to_vec()).is_err());
}

/// The program sets to 0 what a baseline leaves of a flat row, or of one that is
/// the baseline itself; the engine keeps its rounding. Where that shows in a
/// calibration row, the row is the cause, not a model that amplifies rounding.
#[test]
fn a_calibration_row_that_a_baseline_empties_is_named() {
    let (x, y, groups) = data();
    let message = |json: &str, row: &[f64]| {
        let mut x = x.clone();
        x.row_mut(3).copy_from_slice(row);
        let (chain, z) = fit(json, &x, &y, &groups);
        let pls = Pls::fit(&z, &y, 2, false).unwrap();
        let exported = program(&chain, Final::Pls(&pls));
        let engine = pls.predict(&z).unwrap();
        let checked = exported.check(&x, &z, &engine, None, 1e-10, 1e-10);
        checked.err().map_or(String::new(), |e| e.message.clone())
    };
    let peak = r#"{"step":"PeakNormalizer","Point":5,"PositionUnits":"index"}"#;
    let line: Vec<f64> = (0..40).map(|j| 0.3 + 0.017 * f64::from(j)).collect();
    for (step, json, row) in [
        (
            1,
            format!(r#"[{{"step":"PolynomialBaseline","Order":2}},{peak}]"#),
            &line,
        ),
        (
            1,
            format!(r#"[{{"step":"AsLS","Lambda":100}},{peak}]"#),
            &vec![0.7; 40],
        ),
        (
            2,
            format!(
                r#"[{{"step":"VectorNormalizer"}},{{"step":"PolynomialBaseline","Order":2}},{peak}]"#
            ),
            &line,
        ),
    ] {
        let said = message(&json, row);
        let expected = format!("Step {step} leaves nothing of calibration row 3 (0-based) but");
        assert!(said.starts_with(&expected), "{json}: {said}");
        assert!(said.contains("Leave such rows out of the fit."), "{said}");
    }
    // A hull leaves exactly 0 of a flat row in the engine too: nothing differs.
    let hull = format!(r#"[{{"step":"RubberbandBaseline"}},{peak}]"#);
    assert_eq!(message(&hull, &[0.7; 40]), "");
}

/// The corners of the hull are the spectrum's own values, so the first and the
/// last variable are exactly 0 after it, and stay so when the program is run
/// with random roundings: no scaler divides rounding there.
#[test]
fn a_rubber_band_leaves_exactly_0_at_its_corners() {
    let (x, y, groups) = data();
    let json = r#"[{"step":"SNV"},{"step":"RubberbandBaseline"}]"#;
    let (chain, z) = fit(json, &x, &y, &groups);
    assert!((0..z.rows).all(|i| z.get(i, 0) == 0.0 && z.get(i, 39) == 0.0));
    let pls = Pls::fit(&z, &y, 2, true).unwrap();
    let exported = program(&chain, Final::Pls(&pls));
    let mut noise = Some(Noise(7));
    for i in 0..x.rows {
        let out = apply(&exported.stages[..2], x.row(i).to_vec(), &mut noise).unwrap();
        assert!(out[0] == 0.0 && out[39] == 0.0);
        assert!(out.iter().zip(z.row(i)).any(|(a, b)| a != b));
    }
    let engine = pls.predict(&z).unwrap();
    exported.check(&x, &z, &engine, None, 1e-10, 1e-10).unwrap();
}

/// OPLS and OSC take each component of what the ones before it left; EPO, DO
/// and GLSW all at once; GLSW alone leaves out the mean it subtracted.
#[test]
fn a_filter_keeps_the_order_and_the_mean_of_its_kind() {
    let (x, y, groups) = data();
    let filter = |json: &str| {
        let stages = fit(json, &x, &y, &groups).0.portable_stages().unwrap();
        assert_eq!(stages.len(), 1);
        stages[0].clone()
    };
    let external = r#""XExternal":[[1,2,0,0,1],[0,2,1,3,1],[1,1,0,2,2]]"#;
    let five = |step: &str| {
        let json = format!(r#"[{{"step":"IndexSelector","features":[3,9,14,20,31]}},{step}]"#);
        fit(&json, &x, &y, &groups).0.portable_stages().unwrap()[1].clone()
    };
    for (stage, expected, components) in [
        (
            filter(r#"[{"step":"OPLSFilter","NumComponents":2}]"#),
            (true, true),
            2,
        ),
        (
            filter(r#"[{"step":"OSC","Method":"sjoblom"}]"#),
            (true, true),
            2,
        ),
        (
            filter(r#"[{"step":"DirectOrthogonalization","NumComponents":2}]"#),
            (false, true),
            2,
        ),
        (filter(r#"[{"step":"EPO"}]"#), (false, true), 0),
        (
            five(&format!(r#"{{"step":"EPO",{external}}}"#)),
            (false, true),
            2,
        ),
        (
            filter(r#"[{"step":"GLSW","NumComponents":3}]"#),
            (false, false),
            3,
        ),
    ] {
        let Stage::Filter {
            mean,
            weights,
            loadings,
            sequential,
            restore,
        } = &stage
        else {
            panic!("{stage:?}");
        };
        assert_eq!((*sequential, *restore), expected);
        assert_eq!(weights.len(), components * mean.len());
        assert_eq!(loadings.len(), weights.len());
        // One after the other is not all at once where the components are not
        // orthogonal: a wrong flag would be another filter.
        let other = Stage::Filter {
            mean: mean.clone(),
            weights: weights.clone(),
            loadings: loadings.clone(),
            sequential: !sequential,
            restore: *restore,
        };
        let row = &x.row(7)[..mean.len()];
        let one = |stage: &Stage| apply_one(stage, row, &mut true, &mut None).unwrap();
        let apart = largest(one(&stage).iter().zip(one(&other)).map(|(a, b)| a - b));
        assert_eq!(apart > 1e-6, *sequential, "{expected:?} {apart:e}");
    }
    // Paired standards: the mean difference is taken away and stays away.
    let paired = five(&format!(
        r#"{{"step":"GLSW","Mode":"paired","ApplyMean":true,{external},"XReference":[[1,1,0,0,1],[0,2,0,3,1],[1,1,0,1,1]]}}"#
    ));
    let Stage::Filter { mean, restore, .. } = paired else {
        panic!()
    };
    assert!((mean[1] - 1.0 / 3.0).abs() < 1e-15 && mean[0] == 0.0 && !restore);
}

/// A row without a divisor: refused, or unchanged where the band is empty.
#[test]
fn a_normalisation_treats_a_zero_divisor_as_its_step_does() {
    let (x, y, groups) = data();
    let stage = |json: &str| {
        let stages = fit(json, &x, &y, &groups).0.portable_stages().unwrap();
        stages[0].clone()
    };
    let one = |stage: &Stage, row: &[f64]| apply_one(stage, row, &mut true, &mut None);
    let [zero, flat] = [0.0, 0.1].map(|v| vec![v; 40]);
    let ramp: Vec<f64> = (0..40).map(|j| 1.0 + 0.3 * j as f64).collect();
    let norm = stage(r#"[{"step":"VectorNormalizer"}]"#);
    assert_eq!(one(&norm, &zero), None);
    let unit = one(&norm, &flat).unwrap();
    assert!((unit[7] - 40f64.sqrt().recip()).abs() < 1e-15);
    // In any units, and for a high order.
    let high = stage(r#"[{"step":"VectorNormalizer","LNorm":300}]"#);
    for scale in [1e-300, 1e-10, 1e300] {
        let row: Vec<f64> = ramp.iter().map(|v| v * scale).collect();
        for norm in [&norm, &high] {
            let (own, plain) = (one(norm, &row).unwrap(), one(norm, &ramp).unwrap());
            assert!(own.iter().zip(&plain).all(|(a, b)| (a - b).abs() < 1e-14));
        }
    }
    let range = stage(r#"[{"step":"RangeNormalizer"}]"#);
    assert_eq!((one(&range, &zero), one(&range, &flat)), (None, None));
    assert_eq!(one(&range, &ramp).unwrap()[39], 1.0);
    let top = stage(r#"[{"step":"RangeNormalizer","UseMin":false}]"#);
    assert_eq!(one(&top, &zero), None);
    assert_eq!(one(&top, &flat).unwrap(), vec![1.0; 40]);
    // The peak, the band, and the band above its own line.
    let peak = stage(r#"[{"step":"PeakNormalizer","Point":5,"PositionUnits":"index"}]"#);
    let mut hole = ramp.clone();
    hole[5] = 0.0;
    assert_eq!(one(&peak, &hole).unwrap(), hole);
    assert_eq!(one(&peak, &ramp).unwrap()[5], 1.0);
    let area = r#""PositionUnits":"axis","Aggregation":"area","BaselineCorrection":true"#;
    let band = stage(&format!(
        r#"[{{"step":"BandNormalizer","Start":930,"End":1010,{area}}}]"#
    ));
    assert_eq!(one(&band, &ramp).unwrap(), ramp);
    assert_eq!(one(&band, &flat).unwrap(), flat);
    // The interval: refused where it is flat, or 0.
    let mut dead = ramp.clone();
    dead[3..=8].fill(0.1);
    for step in ["SubsetSNV", "CenteredVectorNormalizer"] {
        let json = format!(r#"[{{"step":"{step}","Variables":[3,4,5,6,7,8]}}]"#);
        let own = stage(&json);
        assert_eq!(one(&own, &dead), None);
        assert!(one(&own, &ramp).is_some());
        let zeros = stage(&json.replace("}]", r#","ZeroScale":"zero"}]"#));
        assert_eq!(one(&zeros, &dead).unwrap(), zero);
    }
    // A median quotient of 0 or less.
    let quotient = stage(r#"[{"step":"PQN"}]"#);
    let negative: Vec<f64> = ramp.iter().map(|v| -v).collect();
    assert_eq!(
        (one(&quotient, &zero), one(&quotient, &negative)),
        (None, None)
    );
    // The lowest quarter all the same: a spread of rounding alone.
    let robust = stage(r#"[{"step":"RNV"}]"#);
    let hidden = stage(r#"[{"step":"RNV","Epsilon":0.01}]"#);
    let bare = stage(r#"[{"step":"RNV","Epsilon":0}]"#);
    dead[3..=20].fill(0.1);
    assert_eq!((one(&robust, &dead), one(&bare, &dead)), (None, None));
    let own = one(&hidden, &dead).unwrap();
    assert!((own[39] - (ramp[39] - 0.1) / 0.01).abs() < 1e-9 && own[4] == 0.0);
    // Zeros have none at all: the epsilon divides them, as in the engine.
    assert_eq!(one(&robust, &zero).unwrap(), zero);
    assert_eq!(one(&bare, &zero), None);
    // One channel lies on its own line.
    let point = stage(&format!(
        r#"[{{"step":"BandNormalizer","Start":930,"End":930,{area}}}]"#
    ));
    assert_eq!(one(&point, &ramp).unwrap(), ramp);
}

#[test]
fn a_leading_imputer_takes_nan_and_never_inf() {
    let (mut x, y, groups) = data();
    x.data[7] = f64::NAN;
    x.data[3 * 40 + 11] = f64::NAN;
    let (chain, z) = fit(
        r#"[{"step":"FittedImputer","Strategy":"mean"},{"step":"SNV"}]"#,
        &x,
        &y,
        &groups,
    );
    let pls = Pls::fit(&z, &y, 2, false).unwrap();
    let exported = program(&chain, Final::Pls(&pls));
    assert!(exported.accepts_missing());
    let expected = pls.predict(&z).unwrap();
    for i in [0, 3] {
        assert!((exported.run(x.row(i)).unwrap()[0] - expected[i]).abs() < 1e-12);
    }
    let mut row = x.row(0).to_vec();
    row[0] = f64::INFINITY;
    assert!(exported.run(&row).is_none());
    let source = exported.python(None);
    assert!(source.contains("if any(math.isinf(v) for v in x):"));
    assert!(!source.contains("x = _checked([float(v) for v in values])"));
    // Without the imputer NaN is refused, and flat rows always are.
    let (chain, z) = fit(r#"[{"step":"SNV"}]"#, &data().0, &y, &groups);
    let exported = program(&chain, Final::Pls(&Pls::fit(&z, &y, 2, false).unwrap()));
    assert!(exported.run(x.row(0)).is_none());
    assert!(exported.run(&[0.1; 40]).is_none());
    assert!(exported.run(&[1.0; 39]).is_none());
}

#[test]
fn unsupported_steps_are_refused_by_name_and_position() {
    let (x, y, groups) = data();
    for (json, name) in [
        (
            r#"[{"step":"FeatureModeScaler"}]"#,
            "Step 1 (FeatureModeScaler)",
        ),
        (
            r#"[{"step":"SNV"},{"step":"BackgroundFit","Background":[1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1],"Baseline":"whittaker"}]"#,
            "Step 2 (BackgroundFit)",
        ),
        (
            r#"[{"step":"BackgroundFit","Background":[1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1,1,2,3,4,5,6,7,8,9,1],"Asymmetry":0}]"#,
            "asymmetry above 0",
        ),
        (r#"[{"step":"GroupCenter"}]"#, "Within-group centering"),
        (
            r#"[{"step":"FittedImputer","Strategy":"interpolate"}]"#,
            "Step 1 (FittedImputer)",
        ),
        (
            r#"[{"step":"SNV"},{"step":"FittedImputer"}]"#,
            "Step 2 (FittedImputer)",
        ),
        (
            r#"[{"step":"SavGol","window":5,"polyOrder":2,"derivative":1,"dimension":1}]"#,
            "across samples",
        ),
        (
            r#"[{"step":"ModifiedSincFilter","Window":11,"Dimension":1}]"#,
            "across samples",
        ),
        (
            r#"[{"step":"LOWESSSmoother","Span":0.2,"RobustIterations":2}]"#,
            "robustIterations: 0",
        ),
        (
            r#"[{"step":"PSplineSmoother","NumKnots":9,"Lambda":"gcv"}]"#,
            "lambdaScope: \"calibration\"",
        ),
        (
            r#"[{"step":"BEADS","Cutoff":0.1,"Solver":"pcg"}]"#,
            "Step 1 (BEADS) cannot be exported. BEADS solves a system over the whole spectrum in every round, too long a program for this export, whatever its solver. Subtract the baseline with another step, such as asls() or arpls()",
        ),
    ] {
        let (chain, _) = fit(json, &x, &y, &groups);
        let e = chain.portable_stages().unwrap_err();
        assert_eq!(e.id, "patworks:io:UnsupportedExport", "{json}");
        assert!(e.message.contains(name), "{json}: {}", e.message);
    }
    let zero = Stage::Scale {
        center: vec![0.0],
        scale: vec![0.0],
    };
    assert_eq!(
        zero.checked().unwrap_err().id,
        "patworks:io:InvalidExportState"
    );
    assert!(Stage::Impute(vec![f64::NAN]).checked().is_err());
    assert!(decode(&[2.0, 5.0, 1.0]).is_err());
    // A scatter correction whose reference is none of its terms.
    let scatter = |reference| Stage::Scatter {
        weights: vec![1.0; 3],
        reference,
        basis: vec![1.0; 12],
    };
    let ends = [
        Stage::Scale {
            center: vec![0.0; 3],
            scale: vec![1.0; 3],
        },
        Stage::Linear {
            bias: vec![0.0],
            gain: vec![1.0],
            coef: vec![1.0; 3],
        },
    ];
    let whole = |first: Stage| Program::new(3, [&[first], &ends[..]].concat());
    assert!(whole(scatter(1)).is_ok() && whole(scatter(2)).is_err());
    assert!(Program::new(3, vec![Stage::Snv]).is_err());
}

#[test]
fn the_domain_keeps_limits_only_and_checks_its_rows() {
    let (x, y, groups) = data();
    let (chain, z) = fit(r#"[{"step":"SNV"}]"#, &x, &y, &groups);
    let pls = Pls::fit(&z, &y, 3, false).unwrap();
    let none = Mat::zeros(0, z.cols);
    let (d, reference) = Domain::new(Latent::Pls(&pls), &z, 0.95, PARAMETRIC, &none).unwrap();
    assert!(reference.is_empty());
    // The hat matrix of the centred scores plus the mean: its trace is A + 1.
    let mut trace = 0.0;
    for i in 0..z.rows {
        let t = pls.x_scores.row(i);
        trace += 1.0 / 24.0
            + (0..3)
                .map(|j| {
                    (0..3)
                        .map(|k| (t[k] - d.center[k]) * d.leverage_map[j * 3 + k])
                        .sum::<f64>()
                        .powi(2)
                })
                .sum::<f64>();
    }
    assert!((trace - 4.0).abs() < 1e-12, "{trace}");
    // A probe far outside is flagged and changes no limit.
    let far = Mat::new(1, z.cols, z.row(0).iter().map(|v| 3.0 * v).collect()).unwrap();
    let (e, reference) = Domain::new(Latent::Pls(&pls), &z, 0.95, PARAMETRIC, &far).unwrap();
    assert_eq!(d.limits, e.limits);
    assert_eq!(reference[0][9], 1.0);
    let id = |r: Result<(Domain, Vec<[f64; 10]>)>| r.unwrap_err().id;
    let mut swapped = z.clone();
    swapped.row_mut(0).copy_from_slice(z.row(1));
    swapped.row_mut(1).copy_from_slice(z.row(0));
    assert_eq!(
        id(Domain::new(
            Latent::Pls(&pls),
            &swapped,
            0.95,
            PARAMETRIC,
            &none
        )),
        "patworks:diagnostics:InfluenceCalibrationOnly"
    );
    let short = Mat::new(23, z.cols, z.data[..23 * z.cols].to_vec()).unwrap();
    assert_eq!(
        id(Domain::new(
            Latent::Pls(&pls),
            &short,
            0.95,
            PARAMETRIC,
            &none
        )),
        "patworks:io:ExportCalibration"
    );
    // The confidence at an order statistic: that row lies on the limit.
    let t2_row = {
        let c =
            crate::latent_diagnostics::latent_diagnostics(Latent::Pls(&pls), &z, &[], None, 0.95)
                .unwrap();
        let t2 = c.calibration.t2.column(2);
        (0..24).max_by(|&a, &b| t2[a].total_cmp(&t2[b])).unwrap()
    };
    let top = Mat::new(1, z.cols, z.row(t2_row).to_vec()).unwrap();
    assert_eq!(
        id(Domain::new(
            Latent::Pls(&pls),
            &z,
            1.0 - 1e-15,
            LimitMethod::Percentile,
            &top
        )),
        "patworks:io:ExportProbes"
    );
    // The program and its text.
    let source = program(&chain, Final::Pls(&pls)).python(Some(&d));
    for part in [
        "def assess(row):",
        "def _prepare(row):",
        "def _finish(x):",
        "_DLimits = [",
    ] {
        assert!(source.contains(part), "{part}");
    }
    assert!(!source.contains('@') || source.lines().all(|l| !l.contains('@') || l == "@_finite"));
    let raw = format!("{:?}", x.get(0, 5));
    assert!(!source.contains(&raw));
}

/// PATworks' closed form (ExportLimitTest): eight points on the axes, two
/// components, one residual eigenvalue L = 0.125/7. Jackson-Mudholkar gives
/// L (1 + z sqrt(2)/3 - 2/9)^3, and F(0.95; 2, 6) = 3 (0.05^(-1/3) - 1).
#[test]
fn the_parametric_limits_have_their_closed_form() {
    let points = [
        [3.0, 0.0, 0.0],
        [-3.0, 0.0, 0.0],
        [0.0, 2.0, 0.0],
        [0.0, -2.0, 0.0],
        [0.0, 0.0, 0.25],
        [0.0, 0.0, -0.25],
        [1.0, 0.0, 0.0],
        [-1.0, 0.0, 0.0],
    ];
    let x = Mat::new(8, 3, points.concat()).unwrap();
    let y: Vec<f64> = points.iter().map(|p| p[0]).collect();
    let pcr = Pcr::fit(&x, &y, 2, RegressionOptions::default()).unwrap();
    let none = Mat::zeros(0, 3);
    let domain = |method| {
        Domain::new(Latent::Pcr(&pcr), &x, 0.95, method, &none)
            .unwrap()
            .0
    };
    let d = domain(PARAMETRIC);
    let t2 = 2.0 * 63.0 / 48.0 * 3.0 * (0.05f64.powf(-1.0 / 3.0) - 1.0);
    let z = 1.644_853_626_951_472_2_f64;
    let q = 0.125 / 7.0 * (1.0 + z * 2f64.sqrt() / 3.0 - 2.0 / 9.0).powi(3);
    assert!((d.limits[0] / t2 - 1.0).abs() < 1e-13, "{}", d.limits[0]);
    assert!((d.limits[1] / q - 1.0).abs() < 1e-13, "{}", d.limits[1]);
    // The percentiles are others, and the leverage limit is the same.
    let p = domain(LimitMethod::Percentile);
    assert!(p.limits[0] < d.limits[0] && p.limits[1] != d.limits[1]);
    assert_eq!(p.limits[2], d.limits[2]);
    for (d, method, rule) in [
        (&d, "parametric", "F-prediction"),
        (&p, "percentile", "calibration-percentile"),
    ] {
        let summary = d.summary().to_json();
        for part in [method, rule] {
            assert!(summary.contains(&format!("\"{part}\"")), "{summary}");
        }
        let stages = model_stages(Final::Pcr(&pcr)).unwrap().to_vec();
        let source = Program::new(3, stages).unwrap().python(Some(d));
        assert!(source.contains(&format!("LIMIT_METHOD = '{method}'\nCONFIDENCE = 0.95\n")));
        assert!(source.contains(&format!(
            "T2 {:?} ({rule}), Q {:?} (",
            d.limits[0], d.limits[1]
        )));
    }
}

#[test]
fn an_undefined_parametric_limit_is_refused() {
    // Three components describe three channels exactly: Q is zero.
    let row = |i: usize| {
        let t = i as f64 + 1.0;
        [t.sin(), (2.0 * t).cos(), (3.0 * t + 1.0).sin()]
    };
    let x = Mat::new(12, 3, (0..12).flat_map(row).collect()).unwrap();
    let y: Vec<f64> = (0..12).map(|i| (i as f64 / 2.0).sin()).collect();
    let none = Mat::zeros(0, 3);
    let pls = Pls::fit(&x, &y, 3, false).unwrap();
    let pcr = Pcr::fit(&x, &y, 3, RegressionOptions::default()).unwrap();
    let origin = RegressionOptions {
        fit_intercept: false,
        scale: false,
    };
    let origin = Pcr::fit(&x, &y, 2, origin).unwrap();
    for (model, words) in [
        (Latent::Pls(&pls), "the 3 components leave no residual"),
        (Latent::Pcr(&pcr), "the 3 components leave no residual"),
        (Latent::Pcr(&origin), "limitMethod: \"percentile\""),
    ] {
        let new = |method| Domain::new(model, &x, 0.95, method, &none);
        let e = new(PARAMETRIC).unwrap_err();
        assert_eq!(e.id, "patworks:io:ExportLimit");
        assert!(e.message.contains(words), "{}", e.message);
        new(LimitMethod::Percentile).unwrap();
    }
}

#[test]
fn numbers_are_python_floats_and_the_verifier_is_filled_in() {
    assert_eq!(
        list(&[1.0, -0.0, 1e-7, 1e22, 0.1]),
        "[1.0, -0.0, 1e-7, 1e22, 0.1]"
    );
    let (x, y, groups) = data();
    let imputer = r#"[{"step":"FittedImputer","Strategy":"mean"}]"#;
    let (chain, z) = fit(imputer, &x, &y, &groups);
    let pls = Pls::fit(&z, &y, 2, false).unwrap();
    let none = Mat::zeros(0, z.cols);
    let (d, _) = Domain::new(Latent::Pls(&pls), &z, 0.9, PARAMETRIC, &none).unwrap();
    let text = program(&chain, Final::Pls(&pls))
        .verifier(Some(&d), 2, 1e-10, 0.0)
        .unwrap();
    assert!(text.contains("if model.LIMIT_METHOD != 'parametric' or model.CONFIDENCE != 0.9:"));
    assert!(text.contains("P, Q = 40, 11") && text.contains("ABS, REL = 1e-10, 0.0"));
    assert!(
        text.contains("nonfinite.tsv") && text.contains("model.assess(row)") && !text.contains('@')
    );
    let bare = program(&fit("[]", &x, &y, &groups).0, Final::Pls(&pls));
    assert!(bare.verifier(None, 2, -1.0, 0.0).is_err());
    let bare = bare.verifier(None, 2, 0.0, 0.0).unwrap();
    assert!(!bare.contains("nonfinite.tsv") && !bare.contains("LIMIT_METHOD"));
}

#[test]
fn a_program_that_checks_the_axis_holds_its_unit_as_digits() {
    let (x, y, groups) = data();
    let (chain, z) = fit("[]", &x, &y, &groups);
    let pls = Pls::fit(&z, &y, 2, false).unwrap();
    let none = Mat::zeros(0, z.cols);
    let (d, _) = Domain::new(Latent::Pls(&pls), &z, 0.9, PARAMETRIC, &none).unwrap();
    let mut exported = program(&chain, Final::Pls(&pls));
    let positional = exported.python(Some(&d));
    let axis: Vec<f64> = (0..40).map(|j| 900.0 + f64::from(j)).collect();
    let unit = "'\"\\\n@OUTER@\u{b5}m";
    let schema = |axis: &[f64], unit: Option<&str>, tolerance, reorder| {
        Schema::new(axis.to_vec(), unit.map(String::from), tolerance, reorder)
    };
    for reorder in [false, true] {
        exported
            .align(schema(&axis, Some(unit), 0.25, reorder).unwrap())
            .unwrap();
        let source = exported.python(Some(&d));
        assert!(source.contains("bytes.fromhex('27225c0a404f5554455240c2b56d').decode('utf-8')"));
        assert!(source.is_ascii() && source.lines().all(|l| !l.contains('@') || l == "@_finite"));
        for part in [
            "def predict(row, metadata):",
            "def predict_many(rows, metadata):",
            "def assess(row, metadata):",
            "def _ordered(row):",
            "_TOL = 0.25",
        ] {
            assert!(source.contains(part), "{part}");
        }
        assert!(!source.contains("def predict(row):"));
        assert!(source.contains(if reorder {
            "_REORDER = True"
        } else {
            "_REORDER = False"
        }));
        let verify = exported.verifier(Some(&d), 2, 0.0, 0.0).unwrap();
        assert!(verify.contains("verify(\"invalid-header.tsv\", 1, \"FeatureUnits\")"));
        let reversed = if reorder { "" } else { "FeatureAxis" };
        assert!(verify.contains(&format!("verify(\"reversed.tsv\", 1, \"{reversed}\")")));
        assert!(verify.contains("model.predict(row, metadata)") && !verify.contains('@'));
    }
    exported
        .align(schema(&axis, None, 0.0, false).unwrap())
        .unwrap();
    assert!(exported.python(None).contains("_AXIS_UNIT = None"));
    let verify = exported.verifier(None, 2, 0.0, 0.0).unwrap();
    assert!(verify.contains("verify(\"invalid-header.tsv\", 1, \"MissingFeatureMetadata\")"));
    // Two channels within twice the tolerance could be either.
    for (axis, tolerance) in [
        (&axis[..], 0.5),
        (&[1.0, 1.0], 0.0),
        (&[1.0, f64::NAN], 0.0),
    ] {
        let e = schema(axis, None, tolerance, true).unwrap_err();
        assert_eq!(e.id, "patworks:io:FeatureAxis");
    }
    assert!(schema(&axis, Some(""), 0.0, true).is_err());
    assert!(exported
        .align(schema(&axis[1..], None, 0.0, true).unwrap())
        .is_err());
    assert!(positional.contains("def predict(row):") && !positional.contains("metadata"));
}

/// The smooth curves are the engine's to the last bit but one: to the last
/// where no exponential is taken, which here is the C library's.
#[test]
fn a_smooth_curve_is_the_engines_bit_for_bit() {
    let (x, y, groups) = data();
    let run = |json: &str, x: &Mat| {
        let (chain, z) = fit(json, x, &y, &groups);
        let stages = chain.portable_stages().unwrap();
        let own = |i| apply(&stages, x.row(i).to_vec(), &mut Some(Noise(1))).unwrap();
        let apart = (0..x.rows).flat_map(|i| {
            let row: Vec<f64> = own(i).iter().zip(z.row(i)).map(|(a, b)| a - b).collect();
            row
        });
        largest(apart)
    };
    for lambda in ["10", "1e4", "1e7"] {
        for (step, bits) in [
            (r#""AsLS","Asymmetry":0.001"#, true),
            (r#""AsLS","MaxIterations":1"#, true),
            (r#""WhittakerFilter""#, true),
            (r#""PSplineSmoother","NumKnots":15"#, true),
            (r#""AirPLS""#, false),
            (r#""ArPLS""#, false),
        ] {
            let json = format!(r#"[{{"step":{step},"Lambda":{lambda}}}]"#);
            let apart = run(&json, &x);
            assert!(
                if bits { apart == 0.0 } else { apart < 1e-8 },
                "{json}: {apart:e}"
            );
        }
    }
    // A selection or a clip before it changes no digit; SNV does, and then the
    // rounding is tried.
    let select = r#"{"step":"RangeSelector","start":920,"end":1050},{"step":"NonNegativeClip"}"#;
    let baseline = r#"{"step":"AsLS","Lambda":1e7}"#;
    assert_eq!(run(&format!("[{select},{baseline}]"), &x), 0.0);
    let apart = run(&format!(r#"[{{"step":"SNV"}},{baseline}]"#), &x);
    assert!(apart > 1e-12, "{apart:e}");
}

/// Of a straight line nothing is left, and smoothing does not change it.
#[test]
fn a_straight_line_is_its_own_baseline() {
    let (x, y, groups) = data();
    let stage = |step: &str| {
        let json = format!(r#"[{{"step":{step},"Lambda":1e8}}]"#);
        let (chain, _) = fit(&json, &x, &y, &groups);
        chain.portable_stages().unwrap()[0].clone()
    };
    let one = |stage: &Stage, row: &[f64]| apply_one(stage, row, &mut true, &mut None).unwrap();
    let line = |a: f64, b: f64| (0..40).map(|j| a + b * f64::from(j)).collect::<Vec<f64>>();
    let mut bent = line(0.3, 0.01);
    bent[20] += 1e-6;
    for row in [line(0.0, 0.0), line(0.1, 0.0), line(1234.567, -0.7)] {
        for step in [r#""AsLS""#, r#""AirPLS""#, r#""ArPLS""#] {
            assert_eq!(one(&stage(step), &row), vec![0.0; 40], "{step}");
            assert!(largest(one(&stage(step), &bent).into_iter()) > 5e-7);
        }
        assert_eq!(one(&stage(r#""WhittakerFilter""#), &row), row);
    }
}

#[test]
fn an_adaptive_step_without_a_program_is_refused() {
    let (x, y, groups) = data();
    let refusal = |json: &str| {
        let e = fit(json, &x, &y, &groups).0.portable_stages().unwrap_err();
        assert_eq!(e.id, "patworks:io:UnsupportedExport");
        e.message.clone()
    };
    for step in ["AsLS", "AirPLS", "ArPLS"] {
        let json = format!(r#"[{{"step":"SNV"}},{{"step":"{step}","Solver":"sparse"}}]"#);
        let message = refusal(&json);
        assert!(message.starts_with(&format!("Step 2 ({step}) cannot be exported.")));
        assert!(message.contains("solver: \"banded\""), "{message}");
    }
    let message = refusal(r#"[{"step":"WhittakerFilter","Lambda":"cv"}]"#);
    assert!(
        message.contains("lambdaScope: \"calibration\""),
        "{message}"
    );
    // Solved after a step that rounds, with a lambda that makes it visible.
    let check = |json: &str| {
        let (chain, z) = fit(json, &x, &y, &groups);
        let pls = Pls::fit(&z, &y, 3, true).unwrap();
        let exported = program(&chain, Final::Pls(&pls));
        exported.check(&x, &z, &pls.predict(&z).unwrap(), None, 1e-10, 1e-10)
    };
    check(r#"[{"step":"AsLS","Lambda":1e9},{"step":"SNV"}]"#).unwrap();
    check(r#"[{"step":"SNV"},{"step":"AsLS","Lambda":100}]"#).unwrap();
    let message = check(r#"[{"step":"SNV"},{"step":"AsLS","Lambda":1e9}]"#)
        .unwrap_err()
        .message
        .clone();
    assert!(message.contains("Step 2 finds a smooth curve"), "{message}");
}

/// The exponential of the program within a rounding of the C library's.
#[test]
fn the_exponential_is_that_of_its_definition() {
    let mut rng = Mt19937::matlab(3);
    for k in 0..20000 {
        let scale = [1e-10, 1e-3, 1.0, 30.0, 1400.0][k % 5];
        let x = (rng.rand() - 0.5) * scale;
        let (own, known) = (whittaker::exp(x), x.exp());
        assert!((own - known).abs() <= 2.0 * f64::EPSILON * known, "{x}");
    }
    assert_eq!(
        (whittaker::exp(0.0), whittaker::exp(-709.0) > 0.0),
        (1.0, true)
    );
}

/// PATworks' whitened PCA is a program too, whose operation is `transform`,
/// alone or behind steps, and a PCA may stand before a regression.
#[test]
fn the_scores_of_a_pca_are_exported() {
    let (x, y, groups) = data();
    for json in [
        r#"[{"step":"PCA","NumComponents":3}]"#,
        r#"[{"step":"PCA","NumComponents":3,"Whiten":true}]"#,
        r#"[{"step":"SNV"},{"step":"SavGol","window":7,"polyOrder":2,"derivative":1},{"step":"PCA","NumComponents":0.99,"Whiten":true}]"#,
    ] {
        let (chain, z) = fit(json, &x, &y, &groups);
        let (before, model) = chain.split_scores().unwrap();
        let input = before.transform(&x).unwrap();
        let mut stages = before.portable_stages().unwrap();
        stages.extend(model_stages(Final::Pca(&model)).unwrap());
        assert_eq!(stages, chain.portable_stages().unwrap());
        assert_eq!(decode(&encode(&stages)).unwrap(), stages);
        let exported = Program::new(x.cols, stages).unwrap().of_scores();
        assert_eq!(exported.outputs(), model.num_components());
        let none = Mat::zeros(0, input.cols);
        let latent = Latent::Pca(&model.pca);
        let (d, _) = Domain::new(latent, &input, 0.95, PARAMETRIC, &none).unwrap();
        exported
            .check(&x, &input, &z.data, Some(&d), 1e-10, 1e-10)
            .unwrap();
        for i in 0..x.rows {
            let own = exported.run(x.row(i)).unwrap();
            let apart = largest(own.iter().zip(z.row(i)).map(|(a, b)| a - b));
            assert!(apart < 1e-11, "{json}: {apart:e}");
        }
        let source = exported.python(Some(&d));
        assert!(source.contains("def transform(row):") && !source.contains("predict("));
        assert!(source.contains("def transform_many(rows):"));
        let verify = exported.verifier(Some(&d), 2, 0.0, 0.0).unwrap();
        assert!(verify.contains("model.transform(row)") && verify.contains("model.transform_many"));
        assert!(!verify.contains("predict") && !verify.contains('@'));
        // The score of another component is named as one.
        let mut moved = z.data.clone();
        moved[1] += 1e-6;
        let refused = exported.check(&x, &input, &moved, None, 1e-10, 1e-10);
        let message = refused.unwrap_err().message.clone();
        assert!(message.contains("and component 1 (0-based)"), "{message}");
        assert!(message.contains("such a score"), "{message}");
    }
    // Before a regression, and between other steps.
    for json in [
        r#"[{"step":"SNV"},{"step":"PCA","NumComponents":4}]"#,
        r#"[{"step":"PCA","NumComponents":5,"Whiten":true},{"step":"StandardScaler"}]"#,
    ] {
        let (chain, z) = fit(json, &x, &y, &groups);
        let pls = Pls::fit(&z, &y, 3, true).unwrap();
        let exported = program(&chain, Final::Pls(&pls));
        let engine = pls.predict(&z).unwrap();
        exported.check(&x, &z, &engine, None, 1e-10, 1e-10).unwrap();
        assert!(exported.python(None).contains("def predict(row):"));
        assert!(chain.split_scores().is_none() == json.contains("StandardScaler"));
    }
    // Whitening divides a component that has no variance left by its rounding.
    let mut flat = x.clone();
    for i in 0..flat.rows {
        let (a, b) = (x.get(i, 12), x.get(i, 28));
        for (j, v) in flat.row_mut(i).iter_mut().enumerate() {
            *v = 1.0 + a * (j as f64 / 7.0).sin() + b + 1e-9 * x.get(i, j);
        }
    }
    let json = r#"[{"step":"PCA","NumComponents":8,"Whiten":true}]"#;
    let (chain, z) = fit(json, &flat, &y, &groups);
    let exported = Program::new(flat.cols, chain.portable_stages().unwrap()).unwrap();
    let refused = exported
        .of_scores()
        .check(&flat, &flat, &z.data, None, 1e-10, 1e-10);
    let message = refused.unwrap_err().message.clone();
    assert!(
        message.contains("whitening divides it by its standard deviation"),
        "{message}"
    );
}

/// The exact sum by integers: every value is a multiple of 2^-60 below 2^60.
fn by_integers(values: &[f64]) -> f64 {
    let unit = 2f64.powi(60);
    // i128 to f64 rounds to nearest, ties to even.
    values.iter().map(|v| (v * unit) as i128).sum::<i128>() as f64 / unit
}

#[test]
fn sums_are_exact_and_rounded_once_as_fsum() {
    let ulp = f64::EPSILON;
    for (values, expected) in [
        (vec![], 0.0),
        (vec![0.1; 10], 1.0),
        (vec![1e16, 1.0, -1e16], 1.0),
        (vec![1e100, 1.0, -1e100, 1e-9], 1.000000001),
        // Half-way cases: to even alone, away from it with a crumb.
        (vec![1.0, ulp / 2.0], 1.0),
        (vec![1.0, ulp / 2.0, 1e-300], 1.0 + ulp),
        (vec![1.0, ulp, ulp / 2.0], 1.0 + 2.0 * ulp),
        (vec![1.0, ulp, ulp / 2.0, -1e-300], 1.0 + ulp),
    ] {
        assert_eq!(sum(values.iter().copied()), expected, "{values:?}");
        assert_eq!(exact_sum(values.iter().copied()), expected, "{values:?}");
    }
    assert!(!sum([f64::MAX, f64::MAX].into_iter()).is_finite());
    let mut rng = Mt19937::matlab(5);
    for case in 0..4000 {
        // Few bits per value make exact half-way sums common.
        let bits = [50, 26, 4][case % 3];
        let mut values: Vec<f64> = (0..2 + case % 17)
            .map(|_| {
                let scale = 2f64.powi((rng.rand() * 58.0) as i32 - 6);
                ((rng.rand() - 0.5) * 2f64.powi(bits)).round() / 2f64.powi(bits) * scale
            })
            .map(|v| (v * 2f64.powi(60)).round() / 2f64.powi(60))
            .collect();
        if case % 2 == 0 {
            values.push(-values.iter().sum::<f64>());
        }
        let expected = by_integers(&values);
        assert_eq!(sum(values.iter().copied()), expected, "{values:?}");
        assert_eq!(exact_sum(values.iter().copied()), expected, "{values:?}");
    }
}

#[test]
fn a_model_whose_rounding_decides_the_prediction_is_refused() {
    let none = |m: &Mat| Mat::zeros(0, m.cols);
    let (x, y, groups) = data();
    let (chain, z) = fit(r#"[{"step":"SNV"}]"#, &x, &y, &groups);
    let pls = Pls::fit(&z, &y, 3, true).unwrap();
    let engine = pls.predict(&z).unwrap();
    let exported = program(&chain, Final::Pls(&pls));
    let (domain, _) = Domain::new(Latent::Pls(&pls), &z, 0.95, PARAMETRIC, &none(&z)).unwrap();
    let check = |engine: &[f64], domain| exported.check(&x, &z, engine, domain, 1e-10, 1e-10);
    check(&engine, None).unwrap();
    check(&engine, Some(&domain)).unwrap();
    let id = |r: Result<()>| r.unwrap_err().id;
    // Another prediction, another metric, other rows.
    let mut moved = engine.clone();
    moved[5] += 1e-8;
    assert_eq!(id(check(&moved, None)), "patworks:io:UnsupportedExport");
    let mut other = domain.clone();
    other.calibration[3][2] += 1e-8;
    assert_eq!(id(check(&engine, Some(&other))), "patworks:io:ExportDomain");
    assert!(check(&engine[1..], None).is_err());
    // SNV rows sum to zero, so a constant added to every coefficient changes
    // no prediction, but its rounding does: refused even if the calibration
    // rows happen to agree.
    let shifted = |by: f64| {
        let mut p = exported.clone();
        let last = p.stages.len() - 1;
        let Stage::Scale { scale, .. } = p.stages[last - 1].clone() else {
            unreachable!()
        };
        if let Stage::Linear { coef, .. } = &mut p.stages[last] {
            coef.iter_mut().zip(&scale).for_each(|(b, s)| *b += by * s);
        }
        let own: Vec<f64> = (0..x.rows).flat_map(|i| p.run(x.row(i)).unwrap()).collect();
        p.check(&x, &z, &own, None, 1e-10, 1e-10)
    };
    shifted(1.0).unwrap();
    assert_eq!(id(shifted(1e9)), "patworks:io:UnsupportedExport");
}

#[test]
fn the_exported_assess_gives_the_reference_metrics() {
    let (x, y, groups) = data();
    for json in CHAINS {
        let (chain, z) = fit(json, &x, &y, &groups);
        let pls = Pls::fit(&z, &y, 3, true).unwrap();
        let pcr = Pcr::fit(&z, &y, 3, RegressionOptions::default()).unwrap();
        for (latent, model) in [
            (Latent::Pls(&pls), Final::Pls(&pls)),
            (Latent::Pcr(&pcr), Final::Pcr(&pcr)),
        ] {
            let mut probes = z.clone();
            probes.data.iter_mut().for_each(|v| *v *= 1.5);
            let (d, reference) = Domain::new(latent, &z, 0.93, PARAMETRIC, &probes).unwrap();
            let whole = program(&chain, model);
            let bare = Program {
                width: z.cols,
                stages: whole.stages[whole.stages.len() - 2..].to_vec(),
                schema: None,
                scores: false,
                classes: None,
                spectra: false,
            };
            for (i, row) in reference.iter().enumerate() {
                let (output, own) = bare.assess(probes.row(i), &d).unwrap();
                assert_eq!(output, bare.run(probes.row(i)).unwrap());
                let (_, calibration) = whole.assess(x.row(i), &d).unwrap();
                for k in 0..3 {
                    for (a, e) in [(own[k], row[k]), (calibration[k], d.calibration[i][k])] {
                        assert!((a - e).abs() <= 1e-10 * (1.0 + e.abs()), "{json}: {a} {e}");
                    }
                }
            }
        }
    }
}

/// Several responses are the outputs of one program, in their order, each
/// checked against its own size.
#[test]
fn several_responses_are_exported_together() {
    let (x, y, groups) = data();
    let q = 3;
    let mut responses = Mat::zeros(x.rows, q);
    for (i, v) in y.iter().enumerate() {
        let row = [*v, 1e6 * (x.get(i, 12) + 0.1 * v), 1e-3 * x.get(i, 28)];
        responses.row_mut(i).copy_from_slice(&row);
    }
    for json in CHAINS {
        let (chain, z) = fit(json, &x, &y, &groups);
        let options = Pls2Options {
            num_components: 3,
            scale: true,
            ..Pls2Options::default()
        };
        let model = Pls2::fit(&z, &responses, &options).unwrap();
        let engine = model.predict(&z).unwrap();
        let exported = program(&chain, Final::Pls2(&model));
        assert_eq!(exported.outputs(), q);
        let none = Mat::zeros(0, z.cols);
        let (domain, _) = Domain::new(Latent::Pls2(&model), &z, 0.95, PARAMETRIC, &none).unwrap();
        for i in 0..x.rows {
            let own = exported.run(x.row(i)).unwrap();
            assert_eq!(exported.assess(x.row(i), &domain).unwrap().0, own);
            for (k, (a, e)) in own.iter().zip(engine.row(i)).enumerate() {
                let size = largest(engine.column(k).into_iter());
                assert!((a - e).abs() <= 1e-12 * size, "{json}: {k} {a} {e}");
            }
        }
        let check = |engine: &[f64], domain| exported.check(&x, &z, engine, domain, 0.0, 1e-10);
        check(&engine.data, None).unwrap();
        check(&engine.data, Some(&domain)).unwrap();
        assert!(check(&engine.data[1..], None).is_err());
        // An error of the smallest response that would be nothing in the others.
        let mut moved = engine.data.clone();
        moved[5 * q + 2] += 1e-9 * largest(engine.column(2).into_iter());
        let refused = check(&moved, None).unwrap_err();
        assert_eq!(refused.id, "patworks:io:UnsupportedExport");
        assert!(refused.message.contains("row 5 (0-based) and response 2"));
        let source = exported.python(Some(&domain));
        let rows = source
            .split("_COEF = [\n")
            .nth(1)
            .unwrap()
            .split("\n]")
            .next();
        assert_eq!(rows.unwrap().lines().count(), q);
        let verify = exported.verifier(Some(&domain), 2, 0.0, 1e-10).unwrap();
        assert!(verify.contains(&format!("P, Q = {}, 13", x.cols)));
    }
}

/// Fitted preprocessing alone: the program gives the row that the chain gives.
#[test]
fn steps_without_a_model_are_exported() {
    let (x, y, groups) = data();
    for json in CHAINS.iter().filter(|json| **json != "[]") {
        let (chain, z) = fit(json, &x, &y, &groups);
        let program = Program::of_steps(x.cols, chain.portable_stages().unwrap()).unwrap();
        assert_eq!(program.outputs(), z.cols, "{json}");
        let check = |engine: &Mat| program.check(&x, engine, &engine.data, None, 1e-10, 1e-10);
        check(&z).unwrap_or_else(|error| panic!("{json}: {}", error.message));
        let mut moved = z.clone();
        moved.data[5 * z.cols + 1] += 1e-3 * (1.0 + largest(z.column(1).into_iter()));
        let refused = check(&moved).unwrap_err();
        assert_eq!(refused.id, "patworks:io:UnsupportedExport");
        assert!(
            refused.message.contains("row 5 (0-based) and variable 1"),
            "{}",
            refused.message
        );
        let source = program.python(None);
        assert!(source.contains("def transform(row):") && source.contains("def transform_many("));
        let verify = program.verifier(None, 2, 0.0, 1e-10).unwrap();
        assert!(verify.contains(&format!("P, Q = {}, {}", x.cols, z.cols)));
    }
    let model = Pls::fit(&x, &y, 2, true).unwrap();
    let kernel = Lssvm::fit(&x, &y, &LssvmOptions::default()).unwrap();
    assert!(Program::of_steps(40, model_stages(Final::Pls(&model)).unwrap().to_vec()).is_ok());
    assert!(Program::of_steps(40, kernel.portable().unwrap()).is_err());
    assert!(Program::new(40, vec![Stage::Snv]).is_err());
}

/// PCR, MLR and LS-SVM learn each response by itself: one program of them all.
#[test]
fn models_of_one_response_are_joined() {
    let (x, y, _) = data();
    let few: Vec<Vec<f64>> = (0..6).map(|j| x.column(6 * j)).collect();
    let few = Mat::from_columns(x.rows, &few);
    let other: Vec<f64> = (0..x.rows).map(|i| 1e3 * x.get(i, 12) + y[i]).collect();
    let options = LssvmOptions::default();
    let of = |y: &[f64]| {
        let pcr = Pcr::fit(&few, y, 3, RegressionOptions::default()).unwrap();
        let mlr = Mlr::fit(&few, y, RegressionOptions::default()).unwrap();
        let kernel = Lssvm::fit(&few, y, &options).unwrap();
        [
            (
                model_stages(Final::Pcr(&pcr)).unwrap().to_vec(),
                pcr.predict(&few).unwrap(),
            ),
            (
                model_stages(Final::Mlr(&mlr)).unwrap().to_vec(),
                mlr.predict(&few).unwrap(),
            ),
            (kernel.portable().unwrap(), kernel.predict(&few).unwrap()),
        ]
    };
    let mut firsts = vec![];
    for ((one, a), (two, b)) in of(&y).into_iter().zip(of(&other)) {
        let stages = joined(vec![one.clone(), two]).unwrap();
        assert_eq!(stages.len(), 2);
        let program = Program::new(6, stages).unwrap();
        let engine: Vec<f64> = a.iter().zip(&b).flat_map(|(a, b)| [*a, *b]).collect();
        program
            .check(&few, &few, &engine, None, 1e-9, 1e-9)
            .unwrap();
        firsts.push(one);
    }
    // Models that see other rows, or of two kinds, are not one.
    let mut away = firsts[0].clone();
    if let Stage::Scale { center, .. } = &mut away[0] {
        center[0] += 1.0;
    }
    assert!(joined(vec![firsts[0].clone(), away]).is_err());
    assert!(joined(vec![firsts[0].clone(), firsts[2].clone()]).is_err());
    assert!(joined(vec![]).is_err());
}

/// Machines with support vectors of their own: each row once, whoever needs it.
#[test]
fn machines_with_other_support_vectors_are_joined() {
    let spec = KernelSpec {
        kind: KernelKind::Rbf,
        scale: 1.5,
        degree: 3,
        offset: 0.0,
    };
    let scale = Stage::Scale {
        center: vec![0.0; 2],
        scale: vec![1.0; 2],
    };
    let of = |centers: &[f64], coef: &[f64], bias: f64| {
        let model = Stage::Kernel {
            spec,
            centers: centers.to_vec(),
            coef: coef.to_vec(),
            bias: vec![bias],
            gain: vec![2.0],
            mean: vec![0.5],
        };
        vec![scale.clone(), model]
    };
    let machines = [
        of(&[1.0, 2.0, 3.0, 4.0], &[0.3, -0.7], 0.1),
        of(&[3.0, 4.0, 5.0, 6.0, 7.0, 8.0], &[1.1, 0.2, -0.4], 0.2),
        of(&[], &[], 0.3),
        of(&[7.0, 8.0], &[0.9], 0.4),
    ];
    let x = Mat::new(3, 2, vec![1.0, 2.5, 4.0, 4.5, 6.5, 7.0]).unwrap();
    let alone: Vec<Vec<f64>> = [0, 1, 3]
        .map(|k| {
            let program = Program::new(2, machines[k].clone()).unwrap();
            (0..3)
                .map(|i| program.run(x.row(i)).unwrap()[0])
                .collect()
        })
        .to_vec();
    let stages = joined(machines.to_vec()).unwrap();
    let Stage::Kernel { centers, coef, .. } = &stages[1] else {
        panic!("a sum over a kernel");
    };
    assert_eq!((centers.len(), coef.len()), (8, 16));
    let program = Program::new(2, stages).unwrap();
    for i in 0..3 {
        let all = program.run(x.row(i)).unwrap();
        assert_eq!(all[2], 2.0 * 0.3 + 0.5);
        for (own, k) in alone.iter().zip([0, 1, 3]) {
            assert!((all[k] - own[i]).abs() < 1e-14);
        }
    }
}

/// A calibration row that the engine takes and the program would not.
#[test]
fn a_calibration_row_that_the_program_refuses_is_named_with_the_reason() {
    let (mut x, y, groups) = data();
    let refusal = |json: &str, x: &Mat| {
        let (chain, z) = fit(json, x, &y, &groups);
        let pls = Pls::fit(&z, &y, 2, false).unwrap();
        let engine = pls.predict(&z).unwrap();
        let exported = program(&chain, Final::Pls(&pls));
        let e = exported.check(x, &z, &engine, None, 1e-10, 1e-10);
        let e = e.err()?;
        assert_eq!(e.id, "patworks:io:UnsupportedExport");
        Some(e.message.clone())
    };
    let munk = r#"[{"step":"MeanFilter"},{"step":"IntensityConverter","InputUnit":"reflectance","OutputUnit":"kubelka_munk"}]"#;
    assert_eq!(refusal(munk, &x), None);
    x.row_mut(6)[10..14].fill(-0.2);
    let message = refusal(munk, &x).unwrap();
    assert!(
        message.contains("row 6 (0-based) at step 2: it has a value of 0 or less"),
        "{message}"
    );
    x.row_mut(6)[..20].fill(0.1);
    let message = refusal(r#"[{"step":"RNV"}]"#, &x).unwrap();
    assert!(
        message.contains("at step 1: its lowest values"),
        "{message}"
    );
}

/// What the last stages amplify was rounded by the first ones: a model whose
/// own coefficients are small is refused too, with the cause.
#[test]
fn rounding_that_a_later_step_amplifies_is_refused() {
    let (x, y, groups) = data();
    let refusal = |json: &str, x: &Mat, scale: bool| {
        let (chain, z) = fit(json, x, &y, &groups);
        let pls = Pls::fit(&z, &y, 3, scale).unwrap();
        // The program's own predictions as the engine's: only the rounding
        // can refuse them.
        let exported = program(&chain, Final::Pls(&pls));
        let own: Vec<f64> = (0..x.rows)
            .flat_map(|i| exported.run(x.row(i)).unwrap())
            .collect();
        exported
            .check(x, &z, &own, None, 1e-10, 1e-10)
            .err()
            .map(|e| {
                assert_eq!(e.id, "patworks:io:UnsupportedExport");
                e.message.clone()
            })
    };
    let mirror =
        r#"{"step":"SavGol","window":11,"polyOrder":2,"derivative":1,"paddingMode":"mirror"}"#;
    // Where every spectrum is flat, each at its own level, the derivative is
    // zero up to rounding, and a scaler divides that rounding by its own size.
    // The ends of a mirrored derivative are exactly zero: the program has a
    // stage for them, which does not count as a step.
    let scaled = format!(r#"[{mirror},{{"step":"StandardScaler"}}]"#);
    let mut plateau = x.clone();
    for i in 0..x.rows {
        plateau.row_mut(i)[5..25].fill(1.1 + 0.137 * i as f64);
    }
    let message = refusal(&scaled, &plateau, false).unwrap();
    assert!(
        message.contains("step 2 (a scaler)") && message.contains("constant to rounding"),
        "{message}"
    );
    assert_eq!(refusal(&scaled, &x, false), None);
    let interp = mirror.replace("mirror", "interp");
    assert_eq!(refusal(&format!("[{mirror}]"), &x, false), None);
    assert_eq!(
        refusal(
            &format!(r#"[{interp},{{"step":"StandardScaler"}}]"#),
            &x,
            true
        ),
        None
    );
    // The same spectra on a baseline of 1e8: the PLS's own scaling then
    // meets a divisor above its floor (one eps) that is rounding all the same.
    let mut high = x.clone();
    high.data.iter_mut().for_each(|v| *v += 1e8);
    let message = refusal(&format!("[{mirror}]"), &high, true).unwrap();
    assert!(
        message.contains("the scaling inside the model"),
        "{message}"
    );
    // SNV alone loses nothing more here: the differences from the mean are
    // exact and the mean's own rounding is common to all. A moving average
    // before it rounds each variable on its own.
    let filtered = r#"[{"step":"MeanFilter","window":4},{"step":"SNV"}]"#;
    assert_eq!(refusal(r#"[{"step":"SNV"}]"#, &high, false), None);
    assert_eq!(refusal(filtered, &x, false), None);
    let message = refusal(filtered, &high, false).unwrap();
    assert!(
        message.contains("values up to 1.0e8") && message.contains("baseline"),
        "{message}"
    );
}

const KERNELS: [KernelKind; 4] = [
    KernelKind::Linear,
    KernelKind::Rbf,
    KernelKind::Polynomial,
    KernelKind::Sigmoid,
];

#[test]
fn a_least_squares_machine_is_exported_with_every_kernel() {
    let (x, y, groups) = data();
    let (chain, z) = fit(r#"[{"step":"SNV"}]"#, &x, &y, &groups);
    for kernel in KERNELS {
        for scale in [true, false] {
            let options = LssvmOptions {
                kernel,
                scale,
                kernel_scale: (kernel == KernelKind::Sigmoid).then_some(9.0),
                ..LssvmOptions::default()
            };
            let model = Lssvm::fit(&z, &y, &options).unwrap();
            let engine = model.predict(&z).unwrap();
            let own = model.portable().unwrap();
            let mut stages = chain.portable_stages().unwrap();
            stages.extend(own.clone());
            assert_eq!(decode(&encode(&stages)).unwrap(), stages);
            let program = Program::new(40, stages).unwrap();
            program.check(&x, &z, &engine, None, 1e-10, 1e-10).unwrap();
            // Weights alone, or every calibration row as the model sees it.
            let source = program.python(None);
            assert_eq!(
                source.contains("def _kernel("),
                kernel != KernelKind::Linear
            );
            let seen = format!("{:?}", model.training_x.get(3, 7));
            assert_eq!(source.contains(&seen), kernel != KernelKind::Linear);
            // Two outputs with one set of stored rows: the second one twice as
            // large and 1 higher.
            let twice = match own.last().unwrap().clone() {
                Stage::Linear { bias, gain, coef } => Stage::Linear {
                    bias: vec![bias[0], 2.0 * bias[0] + 1.0],
                    gain: vec![gain[0], 2.0 * gain[0]],
                    coef: [&coef[..], &coef].concat(),
                },
                Stage::Kernel {
                    spec,
                    centers,
                    coef,
                    bias,
                    gain,
                    mean,
                } => Stage::Kernel {
                    spec,
                    centers,
                    coef: [&coef[..], &coef].concat(),
                    bias: vec![bias[0], bias[0]],
                    gain: vec![gain[0], 2.0 * gain[0]],
                    mean: vec![mean[0], 1.0],
                },
                other => panic!("{other:?}"),
            };
            let pair = Program::new(40, vec![own[0].clone(), twice]).unwrap();
            assert_eq!(pair.outputs(), 2);
            for (i, e) in engine.iter().enumerate() {
                let got = pair.run(z.row(i)).unwrap();
                assert!((got[0] - e).abs() < 1e-10 && (got[1] - 2.0 * e - 1.0).abs() < 1e-10);
            }
        }
    }
}

#[test]
fn a_kernel_model_whose_terms_cancel_is_refused_with_the_cause() {
    let (x, y, _) = data();
    let options = LssvmOptions {
        gamma: 1e13,
        kernel_scale: Some(300.0),
        ..LssvmOptions::default()
    };
    let model = Lssvm::fit(&x, &y, &options).unwrap();
    let engine = model.predict(&x).unwrap();
    let program = Program::new(40, model.portable().unwrap()).unwrap();
    let error = program
        .check(&x, &x, &engine, None, 1e-10, 1e-10)
        .unwrap_err();
    assert_eq!(error.id, "patworks:io:UnsupportedExport");
    assert!(
        error.message.contains("Use a smaller gamma"),
        "{}",
        error.message
    );
    // A kernel is the end of a program.
    let mut stages = model.portable().unwrap();
    stages.extend(model.portable().unwrap());
    assert!(Program::new(40, stages).is_err());
}

#[test]
fn support_vector_machines_are_exported_with_every_kernel() {
    let (x, y, _) = data();
    let names: Vec<String> = ["b'\\\n", "µ", "a"].map(String::from).to_vec();
    // (by the size of y: three classes that a machine can tell apart)
    let order = crate::sort::order_by_f64_keys(&y);
    let mut labels = vec![String::new(); 24];
    for (place, &i) in order.iter().enumerate() {
        labels[i] = names[place / 8].clone();
    }
    for kernel in KERNELS {
        for nu in [false, true] {
            let machine = MachineOptions {
                kernel,
                kernel_scale: (kernel == KernelKind::Sigmoid).then_some(9.0),
                ..MachineOptions::default()
            };
            let options = SvrOptions {
                tube: if nu {
                    Tube::Nu(0.4)
                } else {
                    Tube::Epsilon(0.1)
                },
                box_constraint: 1.0,
                machine: machine.clone(),
            };
            let model = Svr::fit(&x, &y, &options).unwrap();
            let program = Program::new(40, model.portable().unwrap()).unwrap();
            let engine = model.predict(&x).unwrap();
            program.check(&x, &x, &engine, None, 1e-10, 1e-10).unwrap();

            let options = SvmdaOptions {
                penalty: if nu {
                    Penalty::Nu(0.3)
                } else {
                    SvmdaOptions::default().penalty
                },
                machine,
                ..SvmdaOptions::default()
            };
            let model = Svmda::fit(&x, &Labels::Text(labels.clone()), &options).unwrap();
            let stages = model.portable().unwrap();
            assert_eq!(decode(&encode(&stages)).unwrap(), stages);
            let Labels::Text(classes) = model.classes.clone() else {
                panic!("text")
            };
            let program = Program::new(40, stages.clone()).unwrap();
            let program = program.of_classes(classes.clone()).unwrap();
            let said = model.diagnose(&x).unwrap();
            program
                .check(&x, &x, &said.scores.data, None, 1e-10, 1e-10)
                .unwrap();
            // A row that supports two machines is stored once.
            if let Stage::Kernel { centers, coef, .. } = &stages[1] {
                let mut rows: Vec<usize> = model
                    .machines
                    .iter()
                    .flat_map(|m| m.support.clone())
                    .collect();
                crate::sort::sort_usize(&mut rows);
                rows.dedup();
                assert_eq!(
                    (centers.len(), coef.len()),
                    (rows.len() * 40, rows.len() * 3)
                );
            }
            // The names are digits, whatever is in them.
            let source = program.python(None);
            assert!(
                source.is_ascii() && source.contains("'c2b5'") && source.contains("def decision(")
            );
            assert!(source.contains("def classify(row):") && !source.contains("def predict"));
            let verifier = program.verifier(None, 3, 1e-10, 1e-10).unwrap();
            assert!(verifier.contains("lambda: model.classify(row)") && !verifier.contains('@'));
            // Two of one name, or too few.
            let twice = vec!["a".to_string(), "a".into(), "b".into()];
            for wrong in [twice, classes[..2].to_vec()] {
                assert!(Program::new(40, stages.clone())
                    .unwrap()
                    .of_classes(wrong)
                    .is_err());
            }
        }
    }
    // Votes count the machines of every pair.
    let mut stages = Svr::fit(&x, &y, &SvrOptions::default())
        .unwrap()
        .portable()
        .unwrap();
    stages.push(Stage::Votes(3));
    assert!(Program::new(40, stages).is_err());
}

#[test]
fn a_calibration_row_between_two_classes_is_refused_with_the_reason() {
    // One spectrum in either class, in the middle of the others.
    let rows = [
        [0.0, 0.1],
        [0.2, 0.0],
        [0.55, 0.45],
        [0.55, 0.45],
        [1.1, 0.8],
        [0.9, 0.9],
    ];
    let x = Mat::new(6, 2, rows.concat()).unwrap();
    let labels = Labels::Text(["a", "a", "a", "b", "b", "b"].map(String::from).to_vec());
    let options = SvmdaOptions {
        machine: MachineOptions {
            scale: false,
            ..SvmdaOptions::default().machine
        },
        ..SvmdaOptions::default()
    };
    let model = Svmda::fit(&x, &labels, &options).unwrap();
    let mut stages = model.portable().unwrap();
    // (the boundary moved onto the spectrum, as symmetric data have it)
    let margin = model.diagnose(&x).unwrap().margins.get(2, 0);
    if let Stage::Linear { bias, .. } = &mut stages[1] {
        bias[0] -= margin;
    }
    let program = Program::new(2, stages)
        .unwrap()
        .of_classes(vec!["a".into(), "b".into()])
        .unwrap();
    let engine: Vec<f64> = (0..6)
        .flat_map(|i| program.run(x.row(i)).unwrap())
        .collect();
    let error = program
        .check(&x, &x, &engine, None, 1e-10, 1e-10)
        .unwrap_err();
    assert!(
        error
            .message
            .contains("lies on the boundary between class 0 and class 1"),
        "{}",
        error.message
    );
}

use super::*;
use crate::mt19937::Mt19937;
use crate::preprocess::portable::{decode, encode};
use crate::supervised_pipeline::{Chain, FittedChain};
use crate::{mlr::Mlr, pcr::Pcr, RegressionOptions};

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

const CHAINS: [&str; 17] = [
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
    r#"[{"step":"MeanFilter","window":4,"paddingMode":"reflect"},{"step":"MSC"}]"#,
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
            let exported = program(&chain, model);
            for (i, e) in expected.iter().enumerate() {
                let got = exported.run(x.row(i)).unwrap();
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
        assert!((exported.run(x.row(i)).unwrap() - expected[i]).abs() < 1e-12);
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
        (r#"[{"step":"SNV"},{"step":"EMSC"}]"#, "Step 2 (EMSC)"),
        (r#"[{"step":"RNV"}]"#, "Step 1 (RNV)"),
        (r#"[{"step":"AsLS"}]"#, "Step 1 (AsLS)"),
        (
            r#"[{"step":"SNV"},{"step":"MedianFilter","window":3}]"#,
            "Step 2 (MedianFilter)",
        ),
        (r#"[{"step":"MinMaxScaler"}]"#, "Step 1 (MinMaxScaler)"),
        (r#"[{"step":"PQN"}]"#, "Step 1 (PQN)"),
        (
            r#"[{"step":"SNV"},{"step":"OSC","NumComponents":1}]"#,
            "Step 2 (OSC)",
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
    assert!(Program::new(3, vec![Stage::Snv]).is_err());
}

#[test]
fn the_domain_keeps_limits_only_and_checks_its_rows() {
    let (x, y, groups) = data();
    let (chain, z) = fit(r#"[{"step":"SNV"}]"#, &x, &y, &groups);
    let pls = Pls::fit(&z, &y, 3, false).unwrap();
    let none = Mat::zeros(0, z.cols);
    let (d, reference) = Domain::new(Latent::Pls(&pls), &z, 0.95, &none).unwrap();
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
    let (e, reference) = Domain::new(Latent::Pls(&pls), &z, 0.95, &far).unwrap();
    assert_eq!(d.limits, e.limits);
    assert_eq!(reference[0][9], 1.0);
    let id = |r: Result<(Domain, Vec<[f64; 10]>)>| r.unwrap_err().id;
    let mut swapped = z.clone();
    swapped.row_mut(0).copy_from_slice(z.row(1));
    swapped.row_mut(1).copy_from_slice(z.row(0));
    assert_eq!(
        id(Domain::new(Latent::Pls(&pls), &swapped, 0.95, &none)),
        "patworks:diagnostics:InfluenceCalibrationOnly"
    );
    let short = Mat::new(23, z.cols, z.data[..23 * z.cols].to_vec()).unwrap();
    assert_eq!(
        id(Domain::new(Latent::Pls(&pls), &short, 0.95, &none)),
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
        id(Domain::new(Latent::Pls(&pls), &z, 1.0 - 1e-15, &top)),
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

#[test]
fn numbers_are_python_floats_and_the_verifier_is_filled_in() {
    assert_eq!(
        list(&[1.0, -0.0, 1e-7, 1e22, 0.1]),
        "[1.0, -0.0, 1e-7, 1e22, 0.1]"
    );
    let text = verifier(4, true, true, 2, 1e-10, 0.0).unwrap();
    assert!(text.contains("P, Q = 4, 11") && text.contains("ABS, REL = 1e-10, 0.0"));
    assert!(
        text.contains("nonfinite.tsv") && text.contains("model.assess(row)") && !text.contains('@')
    );
    assert!(verifier(4, false, false, 2, -1.0, 0.0).is_err());
    assert!(!verifier(4, false, false, 2, 0.0, 0.0)
        .unwrap()
        .contains("nonfinite.tsv"));
}

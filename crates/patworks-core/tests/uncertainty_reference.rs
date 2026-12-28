//! Prediction intervals, limit of detection, paired comparison and the
//! latent bootstrap against two references:
//!
//! - `uncertainty_patworks.json` (tools/extract_uncertainty_fixtures.py): the
//!   cases of PATworks' MATLAB tests (limitOfDetection's equations, the
//!   paired comparison's external tables and two-unit bootstrap, the
//!   jackknife+ ranks), with their tolerances;
//! - `uncertainty_reference.json` (tools/make_uncertainty_reference.py): an
//!   independent NumPy / SciPy recomputation on beer: conformal splits and
//!   scores, detection limits of PLS, PCR and MLR, paired summaries and
//!   cluster-bootstrap limits, and bootstrap intervals of PLS and PCA.
//!
//! The JavaScript layer (pipelines, id matching) is exercised end to end by
//! tools/check_uncertainty.mjs; here the core functions are called directly.
//! Tolerances: the PATworks tests' own; against NumPy 1e-10 (absolute below
//! 1, relative above) for fits and statistics, whose observed differences
//! are below 1e-12, and 1e-9 for bootstrap limits (quantiles of refitted
//! replicates, observed below 3e-13).

mod common;

use common::{flat, load, load_beer, matrix, number};
use patworks_core::pls_algorithms::PlsAlgorithm;
use patworks_core::bootstrap::{
    align_latent_factors, jackknife_plus_ranks, run_latent_bootstrap, Alignment, BootstrapOptions,
    IntervalMethod, Kind, ProcrustesMode, Quantity, Resample, Template,
};
use patworks_core::conformal::{calibrate, holdout_split, Method};
use patworks_core::json::Value as CoreValue;
use patworks_core::lod::{limit_of_detection, limits_of_detection, LodModel, LodOptions};
use patworks_core::paired_comparison::{group_summary, paired_intervals, Appearance};
use patworks_core::pipeline::Preprocessing;
use patworks_core::{snv, Mat, Mlr, Pcr, Pls, Pls2, Pls2Options, RegressionOptions};
use serde_json::Value;

fn close(what: &str, actual: &[f64], expected: &[f64], tol: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        if !e.is_finite() {
            assert!(
                a.is_nan() && e.is_nan() || a == e,
                "{what}[{k}]: {a} vs {e}"
            );
            continue;
        }
        let diff = (a - e).abs() / e.abs().max(1.0);
        assert!(diff <= tol, "{what}[{k}]: {a} vs {e} (difference {diff:e})");
    }
}

fn reference_number(v: &Value) -> f64 {
    match v.as_str() {
        Some("Infinity") => f64::INFINITY,
        Some("-Infinity") => f64::NEG_INFINITY,
        _ => number(v),
    }
}

fn beer() -> (Mat, Vec<f64>, Mat, Vec<f64>) {
    let b = load_beer();
    (
        matrix(&b["calibration"]["X"]),
        flat(&b["calibration"]["y"]),
        matrix(&b["test"]["X"]),
        flat(&b["test"]["y"]),
    )
}

#[test]
fn conformal_matches_numpy() {
    let reference = load("uncertainty_reference.json");
    let (x, y, xt, _) = beer();
    for c in reference["conformal"].as_array().unwrap() {
        let groups: Option<Vec<usize>> = c["groups"].as_array().map(|g| {
            let mut seen: Vec<String> = Vec::new();
            g.iter()
                .map(|v| {
                    let s = v.as_str().unwrap().to_string();
                    seen.iter().position(|t| *t == s).unwrap_or_else(|| {
                        seen.push(s);
                        seen.len() - 1
                    })
                })
                .collect()
        });
        let (train, cal) = holdout_split(
            40,
            number(&c["calibrationFraction"]),
            number(&c["seed"]) as u32,
            groups.as_deref(),
        )
        .unwrap();
        let ids: Vec<String> = cal.iter().map(|i| format!("C{}", i + 1)).collect();
        let expected: Vec<String> = c["calibrationIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids, expected, "{}", c["name"]);
        let model = Pls::fit(
            &snv(&x.select_rows(&train)).unwrap(),
            &train.iter().map(|&i| y[i]).collect::<Vec<_>>(),
            4,
            false,
        )
        .unwrap();
        let pred = model.predict(&snv(&x.select_rows(&cal)).unwrap()).unwrap();
        let column = |v: Vec<f64>| Mat::new(v.len(), 1, v).unwrap();
        // Codes of the calibration rows' own groups (0..), as the caller gives them.
        let cal_groups = groups.as_ref().map(|g| {
            let mut seen: Vec<usize> = Vec::new();
            cal.iter()
                .map(|&i| {
                    seen.iter().position(|&s| s == g[i]).unwrap_or_else(|| {
                        seen.push(g[i]);
                        seen.len() - 1
                    })
                })
                .collect::<Vec<_>>()
        });
        let calibration = calibrate(
            Method::Marginal,
            &column(train.iter().map(|&i| y[i]).collect()),
            &column(cal.iter().map(|&i| y[i]).collect()),
            &column(pred),
            cal_groups.as_deref(),
        )
        .unwrap();
        close(
            "scores",
            &calibration.scores.data,
            &flat(&c["scores"]),
            1e-10,
        );
        for iv in c["intervals"].as_array().unwrap() {
            let q = calibration.quantile(number(&iv["coverage"])).unwrap();
            assert_eq!(q.rank as f64, number(&iv["rank"]));
            close("width", &q.widths, &[reference_number(&iv["width"])], 1e-10);
        }
        let point = model.predict(&snv(&xt).unwrap()).unwrap();
        close(
            "test predictions",
            &point,
            &flat(&c["testPrediction"]),
            1e-10,
        );
    }
}

fn lod_model_fit(
    kind: &str,
    x: &Mat,
    y: &[f64],
    components: usize,
) -> (Option<Pls>, Option<Pcr>, Option<Mlr>) {
    let options = RegressionOptions {
        fit_intercept: true,
        scale: false,
    };
    match kind {
        "pls" => (Some(Pls::fit(x, y, components, false).unwrap()), None, None),
        "pcr" => (
            None,
            Some(Pcr::fit(x, y, components, options).unwrap()),
            None,
        ),
        _ => (None, None, Some(Mlr::fit(x, y, options).unwrap())),
    }
}

fn run_lod(
    kind: &str,
    x: &Mat,
    y: &[f64],
    components: usize,
    options: &LodOptions,
) -> patworks_core::Result<patworks_core::lod::Lod> {
    let (pls, pcr, mlr) = lod_model_fit(kind, x, y, components);
    let model = match (&pls, &pcr, &mlr) {
        (Some(m), _, _) => LodModel::Pls(m),
        (_, Some(m), _) => LodModel::Pcr(m),
        (_, _, Some(m)) => LodModel::Mlr(m),
        _ => unreachable!(),
    };
    limit_of_detection(model, x, y, options)
}

fn lod_options(value: &Value) -> LodOptions {
    let mut o = LodOptions::default();
    if let Some(v) = value.get("multiplier") {
        o.multiplier = v.as_f64();
    }
    if let Some(v) = value.get("alpha").and_then(Value::as_f64) {
        o.alpha = v;
    }
    if let Some(v) = value.get("beta").and_then(Value::as_f64) {
        o.beta = v;
    }
    o.spectral_variance = value.get("spectralVariance").and_then(Value::as_f64);
    o.response_variance = value
        .get("responseVariance")
        .and_then(Value::as_f64)
        .map(|v| vec![v]);
    o
}

#[test]
fn lod_matches_patworks_tests() {
    let fixture = load("uncertainty_patworks.json");
    for c in fixture["lod"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        if c.get("steps").is_some()
            || c.get("testX").is_some()
            || c.get("scale").is_some()
            || c.get("cvOffsets").is_some()
        {
            continue; // pipelines, test sets, rescaling and CV: tools/check_uncertainty.mjs
        }
        let x = matrix(&c["X"]);
        let y = flat(&c["y"]);
        let components = c["components"].as_u64().unwrap_or(1) as usize;
        let result = run_lod(
            c["model"].as_str().unwrap(),
            &x,
            &y,
            components,
            &lod_options(&c["options"]),
        );
        if let Some(id) = c["error"].as_str() {
            assert_eq!(result.unwrap_err().id, id, "{name}");
            continue;
        }
        let r = result.unwrap();
        for (key, expected) in c["expect"].as_object().unwrap() {
            let tol = number(&c["absTol"][key]);
            let actual = match key.as_str() {
                "lodMin" => vec![r.lod_min],
                "lodMax" => vec![r.lod_max],
                "sensitivity" => vec![r.sensitivity],
                "leverage" => r.leverage.clone(),
                "loqMaxOverLodMax" => vec![r.loq_max / r.lod_max],
                "multiplier" => vec![r.multiplier],
                "h0Min" => vec![r.h0_min],
                "h0Max" => vec![r.h0_max],
                "pseudoH0" => vec![r.pseudo_h0],
                other => panic!("{name}: unknown key {other}"),
            };
            let e = flat(expected);
            for (a, b) in actual.iter().zip(&e) {
                assert!((a - b).abs() <= tol, "{name}: {key} {a} vs {b}");
            }
        }
    }
}

#[test]
fn lod_of_several_responses_is_that_of_each() {
    // The numbers against NumPy: tools/check_responses.mjs. Here two routes: the
    // same response twice, in two units, is one PLS1 (IKPLS deflates X'Y alone).
    let (x, y, xt, yt) = beer();
    let z = snv(&x).unwrap();
    let pair = |v: &[f64]| {
        let doubled = v.iter().flat_map(|v| [*v, 1000.0 * v]).collect();
        Mat::new(v.len(), 2, doubled).unwrap()
    };
    let options = Pls2Options {
        num_components: 4,
        scale: true,
        ..Pls2Options::default()
    };
    let two = Pls2::fit(&z, &pair(&y), &options).unwrap();
    let one = Pls::fit(&z, &y, 4, true).unwrap();
    let zt = snv(&xt).unwrap();
    let of = |test: (Vec<f64>, Vec<f64>), cv: Vec<f64>| LodOptions {
        test: Some(test),
        cv_predictions: Some(cv),
        ..LodOptions::default()
    };
    let cv: Vec<f64> = y.iter().map(|v| v * 1.01).collect();
    let single = of((yt.clone(), one.predict(&zt).unwrap()), cv.clone());
    let several = of(
        (pair(&yt).data, two.predict(&zt).unwrap().data),
        pair(&cv).data,
    );
    let expected = limit_of_detection(LodModel::Pls(&one), &z, &y, &single).unwrap();
    let model = LodModel::Pls2(&two);
    let both = limits_of_detection(model, &z, &pair(&y), &[1, 0], &several).unwrap();
    for (r, unit) in both.iter().zip([1000.0, 1.0]) {
        close(
            "one response in two units",
            &[
                r.lod_min / unit,
                r.lod_max / unit,
                r.sensitivity * unit,
                r.response_variance / (unit * unit),
                r.test_pseudounivariate_lod / unit,
                r.h0_max,
            ],
            &[
                expected.lod_min,
                expected.lod_max,
                expected.sensitivity,
                expected.response_variance,
                expected.test_pseudounivariate_lod,
                expected.h0_max,
            ],
            1e-10,
        );
    }
    let refused = |responses: &[usize], options: &LodOptions| {
        limits_of_detection(model, &z, &pair(&y), responses, options)
            .unwrap_err()
            .id
    };
    let given = |variances: Vec<f64>| LodOptions {
        response_variance: Some(variances),
        ..LodOptions::default()
    };
    for twice_or_absent in [[0, 0], [0, 2]] {
        assert_eq!(
            refused(&twice_or_absent, &several),
            "patworks:metrics:LODResponseColumns"
        );
    }
    assert_eq!(
        refused(&[0], &given(vec![1.0; 3])),
        "patworks:metrics:LODResponseVariance"
    );
    assert_eq!(
        refused(&[0], &of((yt.clone(), yt.clone()), cv.clone())),
        "patworks:metrics:LODCVPredictions"
    );
    let own = limits_of_detection(model, &z, &pair(&y), &[1], &given(vec![1.0, 4.0])).unwrap();
    assert_eq!(own[0].response_variance, 4.0);
    assert_eq!(
        limit_of_detection(model, &z, &y, &LodOptions::default())
            .unwrap_err()
            .id,
        "patworks:metrics:LODCalibration"
    );
}

#[test]
fn lod_matches_numpy() {
    let reference = load("uncertainty_reference.json");
    let (x, y, xt, yt) = beer();
    for c in reference["lod"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let z = match c["steps"].as_str().unwrap() {
            "snv" => snv(&x).unwrap(),
            "select" => {
                let cols: Vec<usize> = flat(&c["columns"]).iter().map(|&v| v as usize).collect();
                Mat::from_columns(
                    x.rows,
                    &cols.iter().map(|&j| x.column(j)).collect::<Vec<_>>(),
                )
            }
            _ => x.clone(),
        };
        let mut options = LodOptions::default();
        if c["options"].get("multiplier").is_some() {
            options.multiplier = None;
        }
        options.spectral_variance = c["options"]["spectralVariance"].as_f64();
        if c["options"]["cvPredictions"].as_bool() == Some(true) {
            options.cv_predictions = Some(flat(&c["cvPredictions"]));
        }
        let kind = c["model"].as_str().unwrap();
        let components = c["components"].as_u64().unwrap_or(1) as usize;
        if c["options"]["test"].as_bool() == Some(true) {
            let model = Pls::fit(&z, &y, components, false).unwrap();
            options.test = Some((yt.clone(), model.predict(&snv(&xt).unwrap()).unwrap()));
        }
        // Blank spectra: the test spectra, preprocessed (SNV).
        if c["options"]["blankSpectra"].as_bool() == Some(true) {
            options.blank = Some(snv(&xt).unwrap());
        }
        options.legacy = c["options"]["legacy"].as_bool() == Some(true);
        let r = run_lod(kind, &z, &y, components, &options).unwrap();
        let e = &c["expect"];
        let pairs = [
            ("lodMin", r.lod_min),
            ("lodMax", r.lod_max),
            ("loqMax", r.loq_max),
            ("h0Min", r.h0_min),
            ("h0Max", r.h0_max),
            ("sensitivity", r.sensitivity),
            ("analyticalSensitivity", r.analytical_sensitivity),
            ("spectralVariance", r.spectral_variance),
            ("responseVariance", r.response_variance),
            ("pseudounivariateLod", r.pseudounivariate_lod),
            ("pseudoSlope", r.pseudo_slope),
            ("pseudoH0", r.pseudo_h0),
            ("geometryRank", r.geometry_rank as f64),
        ];
        for (key, actual) in pairs {
            close(
                &format!("{name}: {key}"),
                &[actual],
                &[number(&e[key])],
                1e-10,
            );
        }
        close(
            &format!("{name}: leverage"),
            &r.leverage,
            &flat(&e["leverage"]),
            1e-10,
        );
        if let Some(t) = e.get("testPseudounivariateLod") {
            close(
                &format!("{name}: test LOD"),
                &[r.test_pseudounivariate_lod],
                &[number(t)],
                1e-10,
            );
        }
    }
}

#[test]
fn paired_matches_patworks_and_numpy() {
    // PATworks: two batches, the limits [-4, -1].
    let fixture = load("uncertainty_patworks.json");
    let c = fixture["paired"]["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "bootstrapDrawsWholeUnitsAndIsPaired")
        .unwrap();
    let a = flat(&c["predictedA"]);
    let b = flat(&c["predictedB"]);
    let entries: Vec<Appearance> = (0..3)
        .map(|i| Appearance {
            sample: i,
            observed: 0.0,
            prediction_a: a[i],
            prediction_b: b[i],
            weight: 1.0,
        })
        .collect();
    let s = &group_summary(&entries, &[0, 0, 0], 1).unwrap()[0];
    let estimates = [
        s.rmse[1] - s.rmse[0],
        s.mae[1] - s.mae[0],
        s.bias[1] - s.bias[0],
    ];
    let r = paired_intervals(&entries, &[0, 0, 1], 2, 200, 0.9, 51, estimates).unwrap();
    close(
        "two-unit limits",
        &[r[0].lower, r[0].upper],
        &[-4.0, -1.0],
        1e-12,
    );

    // NumPy: beer CV predictions, specimen bootstrap.
    let reference = load("uncertainty_reference.json");
    let cv = &reference["paired"]["cv"];
    let (_, y, _, _) = beer();
    let pa = flat(&cv["predictionsA"]);
    let pb = flat(&cv["predictionsB"]);
    // Fold order (venetian, 5 folds), as the JavaScript layer lists them.
    let order: Vec<usize> = (0..5)
        .flat_map(|f| (0..40).filter(move |i| i % 5 == f))
        .collect();
    let entries: Vec<Appearance> = order
        .iter()
        .map(|&i| Appearance {
            sample: i,
            observed: y[i],
            prediction_a: pa[i],
            prediction_b: pb[i],
            weight: 1.0,
        })
        .collect();
    let s = &group_summary(&entries, &vec![0; 40], 1).unwrap()[0];
    let e = &cv["summary"];
    close(
        "summary",
        &[
            s.rmse[0], s.rmse[1], s.mae[0], s.mae[1], s.bias[0], s.bias[1], s.sep[0], s.sep[1],
            s.syx[0], s.syx[1], s.slope[0], s.slope[1],
        ],
        &[
            "rmseA", "rmseB", "maeA", "maeB", "biasA", "biasB", "sepA", "sepB", "syxA", "syxB",
            "slopeA", "slopeB",
        ]
        .map(|k| number(&e[k])),
        1e-10,
    );
    // Specimens S0..S19 sorted as text: S0, S1, S10, ..., S19, S2, ...
    let mut labels: Vec<String> = (0..20).map(|u| format!("S{u}")).collect();
    labels.sort();
    let cluster: Vec<usize> = order
        .iter()
        .map(|&i| {
            labels
                .iter()
                .position(|l| *l == format!("S{}", i / 2))
                .unwrap()
        })
        .collect();
    let boot = &cv["bootstrap"];
    let estimates = [
        s.rmse[1] - s.rmse[0],
        s.mae[1] - s.mae[0],
        s.bias[1] - s.bias[0],
    ];
    let r = paired_intervals(&entries, &cluster, 20, 500, 0.95, 2300, estimates).unwrap();
    close(
        "specimen bootstrap lower",
        &r.iter().map(|x| x.lower).collect::<Vec<_>>(),
        &flat(&boot["lower"]),
        1e-10,
    );
    close(
        "specimen bootstrap upper",
        &r.iter().map(|x| x.upper).collect::<Vec<_>>(),
        &flat(&boot["upper"]),
        1e-10,
    );
}

fn snv_steps() -> Preprocessing {
    Preprocessing::from_json(&CoreValue::parse(r#"[{"step": "snv"}]"#).unwrap()).unwrap()
}

/// The options of a reference case, as the JavaScript layer passes them.
fn case_options(c: &Value, groups: Option<Vec<usize>>, extra: usize) -> BootstrapOptions {
    let o = &c["options"];
    let text = |k: &str| o[k].as_str().unwrap().to_string();
    BootstrapOptions {
        num_bootstraps: number(&o["numBootstraps"]) as usize,
        seed: number(&o["seed"]) as u32,
        confidence: number(&o["confidence"]),
        method: IntervalMethod::parse(&text("method")).unwrap(),
        resample: o["resample"]
            .as_str()
            .map_or(Resample::Samples, |r| Resample::parse(r).unwrap()),
        alignment: Alignment::parse(&text("alignment")).unwrap(),
        procrustes_mode: ProcrustesMode::parse(&text("procrustesMode")).unwrap(),
        // The default block length is the engine's own (checked against
        // the reference's): blockLength is left out when the case says so.
        block_length: if c["defaultBlockLength"].as_bool() == Some(true) {
            None
        } else {
            o["blockLength"].as_f64().map(|v| v as usize)
        },
        groups,
        extra_components: extra,
        ..BootstrapOptions::default()
    }
}

/// Codes of string labels in sorted order (MATLAB's unique).
fn sorted_codes(labels: &Value) -> Option<Vec<usize>> {
    let list: Vec<String> = labels
        .as_array()?
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let mut distinct = list.clone();
    distinct.sort();
    distinct.dedup();
    Some(
        list.iter()
            .map(|l| distinct.iter().position(|d| d == l).unwrap())
            .collect(),
    )
}

fn compare_block(name: &str, block: &patworks_core::bootstrap::Block, e: &Value, kept: &[usize]) {
    let pick = |v: &[f64]| {
        kept.iter()
            .flat_map(|&i| v[i * block.cols..(i + 1) * block.cols].to_vec())
            .collect::<Vec<_>>()
    };
    close(
        &format!("{name} original"),
        &pick(&block.original),
        &flat(&e["original"]),
        1e-10,
    );
    for (key, actual) in [
        ("lower", &block.lower),
        ("upper", &block.upper),
        ("simultaneousLower", &block.simultaneous_lower),
        ("simultaneousUpper", &block.simultaneous_upper),
    ] {
        close(
            &format!("{name} {key}"),
            &pick(actual),
            &flat(&e[key]),
            1e-9,
        );
    }
    close(
        &format!("{name} critical values"),
        &block.simultaneous_critical_value,
        &flat(&e["simultaneousCriticalValue"]),
        1e-9,
    );
}

#[test]
fn bootstrap_pls_matches_numpy() {
    // Every PLS case but PATworks' defaults (500 draws: tools/check_uncertainty.mjs).
    let reference = load("uncertainty_reference.json");
    let kept: Vec<usize> = flat(&reference["keptVariables"])
        .iter()
        .map(|&v| v as usize)
        .collect();
    let (x, y, xt, _) = beer();
    for c in reference["bootstrapPLS"].as_array().unwrap() {
        if c["defaults"].as_bool() == Some(true) {
            continue;
        }
        let name = c["name"].as_str().unwrap();
        let template = Template {
            kind: Kind::Pls,
            preprocessing: if c["steps"] == "snv" {
                snv_steps()
            } else {
                Preprocessing::default()
            },
            components: number(&c["components"]) as usize,
            scale: false,
            algorithm: PlsAlgorithm::Ikpls1,
        };
        let mut options = case_options(c, sorted_codes(&c["groups"]), 0);
        if c["query"].as_bool() == Some(true) {
            options.query_x = Some(xt.clone());
        }
        let r = run_latent_bootstrap(&template, &x, Some(&y), None, &options).unwrap();
        for (k, rows) in c["firstResamples"].as_array().unwrap().iter().enumerate() {
            let expected: Vec<usize> = flat(rows).iter().map(|&v| v as usize).collect();
            assert_eq!(r.resample_indices[k], expected, "{name}: resample {k}");
        }
        if c["defaultBlockLength"].as_bool() == Some(true) {
            assert_eq!(
                r.block_length,
                Some(number(&c["options"]["blockLength"]) as usize),
                "{name}"
            );
        }
        for (q, key) in [
            (Quantity::Reg, "reg"),
            (Quantity::Vip, "vip"),
            (Quantity::Loadings, "loadings"),
            (Quantity::Weights, "weights"),
        ] {
            let block = &r.blocks.iter().find(|(b, _)| *b == q).unwrap().1;
            compare_block(&format!("{name}: {key}"), block, &c[key], &kept);
        }
        if let Some(oob) = c.get("oob") {
            close(
                &format!("{name}: OOB RMSE"),
                &[r.oob.as_ref().unwrap().rmse],
                &[number(&oob["rmse"])],
                1e-10,
            );
        }
        if let Some(q) = c.get("queryPrediction") {
            let actual = r.query.as_ref().unwrap();
            close(
                &format!("{name}: query lower"),
                &actual.lower,
                &flat(&q["lower"]),
                1e-9,
            );
            close(
                &format!("{name}: query upper"),
                &actual.upper,
                &flat(&q["upper"]),
                1e-9,
            );
        }
    }
}

#[test]
fn bootstrap_pca_matches_numpy() {
    let reference = load("uncertainty_reference.json");
    let kept: Vec<usize> = flat(&reference["keptVariables"])
        .iter()
        .map(|&v| v as usize)
        .collect();
    let (x, _, _, _) = beer();
    for c in reference["bootstrapPCA"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let k = number(&c["components"]) as usize;
        let template = Template {
            kind: Kind::Pca,
            preprocessing: Preprocessing::default(),
            components: k,
            scale: false,
            algorithm: PlsAlgorithm::Ikpls1,
        };
        let options = case_options(c, None, number(&c["extraComponents"]) as usize);
        let r = run_latent_bootstrap(&template, &x, None, None, &options).unwrap();
        let loadings = &r
            .blocks
            .iter()
            .find(|(q, _)| *q == Quantity::Loadings)
            .unwrap()
            .1;
        compare_block(
            &format!("{name}: loadings"),
            loadings,
            &c["loadings"],
            &kept,
        );
        let scores = &r
            .blocks
            .iter()
            .find(|(q, _)| *q == Quantity::Scores)
            .unwrap()
            .1;
        close(
            &format!("{name}: scores lower"),
            &scores.lower,
            &flat(&c["scores"]["lower"]),
            1e-9,
        );
        close(
            &format!("{name}: scores upper"),
            &scores.upper,
            &flat(&c["scores"]["upper"]),
            1e-9,
        );
        let extras = r.score_extras.as_ref().unwrap();
        close(
            &format!("{name}: t-scaled upper"),
            &extras.asymptotic_upper,
            &flat(&c["scoreAsymptoticLimits"]["upper"]),
            1e-10,
        );
        close(
            &format!("{name}: t-scaled lower"),
            &extras.asymptotic_lower,
            &flat(&c["scoreAsymptoticLimits"]["lower"]),
            1e-10,
        );
        close(
            &format!("{name}: pooled lower"),
            &extras.global_lower,
            &flat(&c["scoreGlobalLimits"]["lower"]),
            1e-9,
        );
    }
}

#[test]
fn default_block_length_is_patworks() {
    // max(2, min(n - 1, round(n^(1/3)))) (runLatentBootstrap.m).
    let reference = load("uncertainty_reference.json");
    for pair in reference["defaultBlockLength"].as_array().unwrap() {
        let (n, expected) = (number(&pair[0]) as usize, number(&pair[1]) as usize);
        let x = Mat::new(
            n,
            3,
            (0..n * 3)
                .map(|i| ((i * 7919) % 101) as f64 / 101.0 + (i % 3) as f64)
                .collect(),
        )
        .unwrap();
        let template = Template {
            kind: Kind::Pca,
            preprocessing: Preprocessing::default(),
            components: 1,
            scale: false,
            algorithm: PlsAlgorithm::Ikpls1,
        };
        let options = BootstrapOptions {
            num_bootstraps: 50,
            resample: Resample::MovingBlock,
            method: IntervalMethod::Percentile,
            ..BootstrapOptions::default()
        };
        let r = run_latent_bootstrap(&template, &x, None, None, &options).unwrap();
        assert_eq!(r.block_length, Some(expected), "n = {n}");
    }
}

#[test]
fn procrustes_never_increases_its_objective() {
    // NativeBootstrapTest procrustesDoesNotIncreaseItsAlignmentObjective,
    // on beer: AllowReflection=false, ProcrustesMode "both".
    let (x, _, _, _) = beer();
    let template = Template {
        kind: Kind::Pca,
        preprocessing: Preprocessing::default(),
        components: 2,
        scale: false,
        algorithm: PlsAlgorithm::Ikpls1,
    };
    let options = BootstrapOptions {
        num_bootstraps: 50,
        method: IntervalMethod::Percentile,
        alignment: Alignment::Procrustes,
        procrustes_mode: ProcrustesMode::Both,
        allow_reflection: false,
        seed: 13,
        ..BootstrapOptions::default()
    };
    let r = run_latent_bootstrap(&template, &x, None, None, &options).unwrap();
    assert!(r.num_valid > 0, "no successful replicate to check");
    for (b, d) in r.diagnostics.iter().enumerate().filter(|(_, d)| d.success) {
        assert!(
            d.alignment_objective_after <= d.alignment_objective_before + 1e-12,
            "replicate {b}: {} > {}",
            d.alignment_objective_after,
            d.alignment_objective_before
        );
        assert!(d.rotation_determinant > 0.0, "replicate {b}");
    }
}

#[test]
fn jackknife_plus_ranks_match_patworks() {
    let fixture = load("uncertainty_patworks.json");
    let c = fixture["bootstrap"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "jackknifePlusRanksAreTheExactOrderStatistics")
        .unwrap();
    for row in c["table"].as_array().unwrap() {
        let v = flat(row);
        assert_eq!(
            jackknife_plus_ranks(v[0] as usize, v[1] / 100.0),
            (v[2] as usize, v[3] as usize),
            "n = {}, C = {}",
            v[0],
            v[1]
        );
    }
}

#[test]
fn proper_procrustes_flips_the_last_singular_direction() {
    // alignLatentFactors with AllowReflection=false on a replicate whose
    // matched Procrustes rotation is a reflection: U diag(1, 1, -1) V'
    // (tools/make_uncertainty_reference.py, NumPy SVD).
    let reference = load("uncertainty_reference.json");
    let c = &reference["procrustesReflection"];
    let (q, info) = align_latent_factors(
        &matrix(&c["reference"]),
        &matrix(&c["replicate"]),
        Alignment::Procrustes,
        None,
        None,
        ProcrustesMode::Loadings,
        false,
    )
    .unwrap();
    close("Q", &q.data, &flat(&c["q"]), 1e-10);
    close(
        "determinant",
        &[info.rotation_determinant],
        &[number(&c["rotationDeterminant"])],
        1e-10,
    );
    close(
        "objective before",
        &[info.objective_before],
        &[number(&c["objectiveBefore"])],
        1e-10,
    );
    close(
        "objective after",
        &[info.objective_after],
        &[number(&c["objectiveAfter"])],
        1e-10,
    );
}

#[test]
fn pca_rank_cut_uses_the_raw_replicate_size() {
    // fitBootstrapModel.m: max(size(X)) of the raw rows (20 x 1000), not of
    // the 3 variables RangeSelector keeps: a third variable of noise
    // 3e-7 is below that cut, so 3 components are rank deficient.
    let (n, p) = (20, 1000);
    let mut state: u64 = 12345;
    let mut rnd = || {
        state = (state * 1103515245 + 12345) % 2147483648;
        state as f64 / 2147483648.0 - 0.5
    };
    let mut data = vec![0.0; n * p];
    for i in 0..n {
        for j in 0..p {
            let v = rnd();
            data[i * p + j] = if j == 2 { 3e-7 * v } else { v };
        }
    }
    let x = Mat::new(n, p, data).unwrap();
    let axis: Vec<f64> = (1..=p).map(|j| j as f64).collect();
    let steps = Preprocessing::from_json(
        &CoreValue::parse(r#"[{"step": "RangeSelector", "start": 1, "end": 3}]"#).unwrap(),
    )
    .unwrap();
    let template = Template {
        kind: Kind::Pca,
        preprocessing: steps,
        components: 3,
        scale: false,
        algorithm: PlsAlgorithm::Ikpls1,
    };
    let options = BootstrapOptions {
        num_bootstraps: 50,
        method: IntervalMethod::Percentile,
        extra_components: 0,
        ..BootstrapOptions::default()
    };
    let error = run_latent_bootstrap(&template, &x, None, Some(&axis), &options).unwrap_err();
    assert_eq!(error.id, "patworks:modelSelection:RankDeficient");
    // Without the step the same data are 1000 raw columns either way: full rank.
    let template = Template {
        kind: Kind::Pca,
        preprocessing: Preprocessing::default(),
        components: 3,
        scale: false,
        algorithm: PlsAlgorithm::Ikpls1,
    };
    assert!(run_latent_bootstrap(&template, &x, None, Some(&axis), &options).is_ok());
}

#[test]
fn address_bound_counts_what_patworks_estimate_leaves_out() {
    // PATworks' MaxMemoryMB estimate of beer SNV + PLS 2 (200 draws, BCa)
    // is about 21 MB; KeepBootstraps copies the replicate arrays three
    // more times, which only the address bound counts.
    let (x, y, _, _) = beer();
    let template = Template {
        kind: Kind::Pls,
        preprocessing: snv_steps(),
        components: 2,
        scale: false,
        algorithm: PlsAlgorithm::Ikpls1,
    };
    let options = |keep: bool| BootstrapOptions {
        num_bootstraps: 200,
        keep_bootstraps: keep,
        address_limit_mb: Some(40.0),
        extra_components: 0,
        ..BootstrapOptions::default()
    };
    let r = run_latent_bootstrap(&template, &x, Some(&y), None, &options(false)).unwrap();
    assert!(
        r.estimated_array_mib < 40.0 && r.estimated_array_mib > 10.0,
        "{}",
        r.estimated_array_mib
    );
    let error = run_latent_bootstrap(&template, &x, Some(&y), None, &options(true)).unwrap_err();
    assert_eq!(error.id, "patworks:modelSelection:MemoryLimit");
    assert!(
        error.message.contains("more than this engine can address"),
        "{}",
        error.message
    );
    // Over PATworks' own limit too: PATworks' message comes first.
    let mut tight = options(true);
    tight.max_memory_mb = 5.0;
    let error = run_latent_bootstrap(&template, &x, Some(&y), None, &tight).unwrap_err();
    assert!(
        error
            .message
            .starts_with("Estimated bootstrap/jackknife arrays exceed MaxMemoryMB"),
        "{}",
        error.message
    );
}

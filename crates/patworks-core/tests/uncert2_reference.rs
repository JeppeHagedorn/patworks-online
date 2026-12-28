//! The latent bootstrap with orthogonal filters and smoothers refitted on
//! every replicate (`bootstrap::run_latent_bootstrap_chain`, wave 8):
//!
//! - a chain of plain steps takes the plain route: the numbers of
//!   `run_latent_bootstrap` bit for bit;
//! - PATworks' contract (NativeBootstrapTest,
//!   nativePreprocessingIsRefittedForEveryBootstrapDraw, AbsTol 1e-12;
//!   `uncert2_patworks.json`): a replicate's coefficients are the pipeline
//!   fitted on its rows, here with EPO;
//! - the independent NumPy reference (`uncert2_reference.json`,
//!   tools/make_uncert2_reference.py): EPO(1) + PLS(3), percentile limits
//!   with EPO refitted per replicate, to 1e-8 (observed about 1e-13);
//! - a row that a replicate cannot transform keeps its number in the data, and
//!   a query row is not taken for a calibration row;
//! - refusals: a filter that learns a response under PCA, a selector, and
//!   the GroupCenter / FittedImputer / VIPSelector / SRSelector chain items.
//!
//! The JavaScript layer is exercised by tools/check_uncert2.mjs.

mod common;

use common::{flat, load, load_beer, matrix, number};
use patworks_core::pls_algorithms::PlsAlgorithm;
use patworks_core::bootstrap::{
    run_latent_bootstrap, run_latent_bootstrap_chain, BootstrapOptions, IntervalMethod, Kind,
    Quantity, Template,
};
use patworks_core::json::Value as CoreValue;
use patworks_core::pipeline::Preprocessing;
use patworks_core::supervised_pipeline::Chain;
use patworks_core::{Mat, Pls};

fn close(what: &str, actual: &[f64], expected: &[f64], tol: f64) {
    assert_eq!(actual.len(), expected.len(), "{what}: length");
    for (k, (a, e)) in actual.iter().zip(expected).enumerate() {
        let diff = (a - e).abs() / e.abs().max(1.0);
        assert!(diff <= tol, "{what}[{k}]: {a} vs {e} (difference {diff:e})");
    }
}

fn beer() -> (Mat, Vec<f64>) {
    let b = load_beer();
    (matrix(&b["calibration"]["X"]), flat(&b["calibration"]["y"]))
}

fn template(kind: Kind, components: usize) -> Template {
    Template {
        kind,
        preprocessing: Preprocessing::default(),
        components,
        scale: false,
        algorithm: PlsAlgorithm::Ikpls1,
    }
}

fn epo_chain(external: &Mat, components: usize) -> Chain {
    let json = format!(
        r#"[{{"step": "EPO", "NumComponents": {components}, "XExternal": {{"$matrix": 0}}}}]"#
    );
    Chain::from_json_with(
        &CoreValue::parse(&json).unwrap(),
        &[std::rc::Rc::new(external.clone())],
    )
    .unwrap()
}

fn options(b: usize, seed: u32, method: IntervalMethod) -> BootstrapOptions {
    BootstrapOptions {
        num_bootstraps: b,
        seed,
        method,
        ..BootstrapOptions::default()
    }
}

#[test]
fn plain_chain_gives_the_plain_numbers_bit_for_bit() {
    let (x, y) = beer();
    let steps = r#"[{"step": "snv"}, {"step": "meanCenter"}]"#;
    let chain = Chain::from_json(&CoreValue::parse(steps).unwrap()).unwrap();
    let plain = Template {
        preprocessing: Preprocessing::from_json(&CoreValue::parse(steps).unwrap()).unwrap(),
        ..template(Kind::Pls, 3)
    };
    let o = options(50, 7, IntervalMethod::Bca);
    let a = run_latent_bootstrap(&plain, &x, Some(&y), None, &o).unwrap();
    let b = run_latent_bootstrap_chain(
        &template(Kind::Pls, 3),
        &chain,
        None,
        &x,
        Some(&y),
        None,
        &o,
    )
    .unwrap();
    assert_eq!(a.blocks.len(), b.blocks.len());
    let bits = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
    for ((qa, ba), (qb, bb)) in a.blocks.iter().zip(&b.blocks) {
        assert_eq!(qa, qb);
        for (va, vb) in [
            (&ba.original, &bb.original),
            (&ba.lower, &bb.lower),
            (&ba.upper, &bb.upper),
            (&ba.simultaneous_lower, &bb.simultaneous_lower),
        ] {
            assert_eq!(bits(va), bits(vb), "{qa:?}");
        }
    }
    assert_eq!(
        bits(&a.oob.as_ref().unwrap().mean),
        bits(&b.oob.as_ref().unwrap().mean)
    );
}

#[test]
fn epo_is_refitted_per_replicate_as_patworks_refits_the_pipeline() {
    let upstream = load("uncert2_patworks.json");
    let case = &upstream["bootstrapRefit"][0];
    let tol = number(&case["absTol"]);
    let reference = load("uncert2_reference.json");
    let external = matrix(&reference["external"]);
    let (x, y) = beer();
    let chain = epo_chain(&external, 1);
    let mut o = options(
        number(&case["options"]["numBootstraps"]) as usize,
        number(&case["options"]["seed"]) as u32,
        IntervalMethod::Percentile,
    );
    o.keep_bootstraps = true;
    let r = run_latent_bootstrap_chain(
        &template(Kind::Pls, 2),
        &chain,
        None,
        &x,
        Some(&y),
        None,
        &o,
    )
    .unwrap();
    assert_eq!(r.num_valid, o.num_bootstraps);
    let rows = &r.resample_indices[0];
    let xr = x.select_rows(rows);
    let yr: Vec<f64> = rows.iter().map(|&i| y[i]).collect();
    let (_, z) = chain.fit_transform(&xr, &yr, None).unwrap();
    let pls = Pls::fit(&z, &yr, 2, false).unwrap();
    let reg = &r
        .blocks
        .iter()
        .find(|(q, _)| *q == Quantity::Reg)
        .unwrap()
        .1;
    let (_, kept) = reg.bootstraps.as_ref().unwrap();
    close("replicate 1 coefficients", &kept[..x.cols], &pls.coef, tol);
}

#[test]
fn epo_bootstrap_matches_numpy() {
    let reference = load("uncert2_reference.json");
    let external = matrix(&reference["external"]);
    let kept: Vec<usize> = flat(&reference["kept"])
        .iter()
        .map(|&v| v as usize)
        .collect();
    let (x, y) = beer();
    let c = &reference["bootstrap"][0];
    assert_eq!(c["filter"]["step"], "EPO");
    let o = options(
        number(&c["options"]["numBootstraps"]) as usize,
        number(&c["options"]["seed"]) as u32,
        IntervalMethod::Percentile,
    );
    let chain = epo_chain(&external, number(&c["filter"]["numComponents"]) as usize);
    let r = run_latent_bootstrap_chain(
        &template(Kind::Pls, number(&c["components"]) as usize),
        &chain,
        None,
        &x,
        Some(&y),
        None,
        &o,
    )
    .unwrap();
    for (k, rows) in c["firstResamples"].as_array().unwrap().iter().enumerate() {
        let expected: Vec<usize> = flat(rows).iter().map(|&v| v as usize).collect();
        assert_eq!(r.resample_indices[k], expected, "resample {k}");
    }
    for (q, key) in [
        (Quantity::Reg, "reg"),
        (Quantity::Vip, "vip"),
        (Quantity::Loadings, "loadings"),
    ] {
        let block = &r.blocks.iter().find(|(b, _)| *b == q).unwrap().1;
        let pick = |v: &[f64]| {
            kept.iter()
                .flat_map(|&i| v[i * block.cols..(i + 1) * block.cols].to_vec())
                .collect::<Vec<_>>()
        };
        for (field, actual) in [
            ("original", &block.original),
            ("lower", &block.lower),
            ("upper", &block.upper),
        ] {
            close(
                &format!("{key} {field}"),
                &pick(actual),
                &flat(&c[key][field]),
                1e-8,
            );
        }
    }
    close(
        "OOB RMSE",
        &[r.oob.as_ref().unwrap().rmse],
        &[number(&c["oob"]["rmse"])],
        1e-8,
    );
}

const NON_POSITIVE: &str = "patworks:preprocessing:NonPositivePathLength";

/// Spectra of a varying path length: OPLEC cannot correct a new spectrum
/// whose sign is flipped.
fn path_length_spectra() -> (Mat, Vec<f64>, Chain) {
    let (n, p) = (14, 8);
    let y: Vec<f64> = (0..n).map(|i| 1.0 + 0.4 * (i as f64 * 1.7).sin()).collect();
    let mut data = Vec::new();
    for (i, c) in y.iter().enumerate() {
        let path = 1.0 + 0.2 * (i as f64 * 0.8).cos();
        data.extend((0..p).map(|j| {
            path * (c * (1.0 + (j as f64 * 0.9).sin()) + 2.0 - 0.2 * j as f64)
                + 0.02 * ((i * 7 + j * 3) as f64).sin()
        }));
    }
    let oplec = CoreValue::parse(r#"[{"step": "OPLEC", "NumComponents": 2}]"#).unwrap();
    (Mat::new(n, p, data).unwrap(), y, Chain::from_json(&oplec).unwrap())
}

fn flip(x: &mut Mat, row: usize) {
    x.row_mut(row).iter_mut().for_each(|v| *v = -*v);
}

/// The form that a caller reads as a row of the calibration data.
fn names_a_calibration_row(message: &str) -> bool {
    message.contains("(0-based)")
}

#[test]
fn a_query_row_that_fails_is_named_as_a_query_row() {
    let (x, y, chain) = path_length_spectra();
    let t = template(Kind::Pls, 1);
    let mut o = options(60, 1, IntervalMethod::Percentile);
    o.query_x = Some(x.select_rows(&[0, 1, 2, 3, 4]));
    let run = |o: &BootstrapOptions| run_latent_bootstrap_chain(&t, &chain, None, &x, Some(&y), None, o);
    assert_eq!(run(&o).unwrap().num_failed, 0);
    flip(o.query_x.as_mut().unwrap(), 3);
    let e = run(&o).unwrap_err();
    assert_eq!((e.id, e.row), ("patworks:modelSelection:AllReplicatesFailed", None));
    assert!(e.message.contains(NON_POSITIVE), "{}", e.message);
    assert!(e.message.contains("query row 3 (counted from 0)"), "{}", e.message);
    assert!(!names_a_calibration_row(&e.message), "{}", e.message);

    // A flat query spectrum under SNV, transformed once before the draws.
    let mut snv = t.clone();
    snv.preprocessing = Preprocessing::from_json(&CoreValue::parse(r#"[{"step": "SNV"}]"#).unwrap()).unwrap();
    o.query_x.as_mut().unwrap().row_mut(1).fill(2.0);
    let e = run_latent_bootstrap(&snv, &x, Some(&y), None, &o).unwrap_err();
    assert_eq!((e.id, e.row), ("patworks:preprocessing:FlatSpectrum", None));
    assert!(e.message.contains("query row 1 (counted from 0)"), "{}", e.message);
}

#[test]
fn a_calibration_row_that_fails_in_a_replicate_keeps_its_number_in_the_data() {
    let (mut x, y, chain) = path_length_spectra();
    // Row 6 has almost no signal: the fit on all rows corrects it, some
    // replicates do not, in the fit or out of bag.
    for (j, v) in x.row_mut(6).iter_mut().enumerate() {
        let bend = ((11 * (j + 1) * (j + 2) + 5 * j) as f64).sin();
        *v = 0.02 * *v + 0.05 * bend + 0.02 * ((42 + 3 * j) as f64).sin();
    }
    let o = options(60, 0, IntervalMethod::Percentile);
    let r = run_latent_bootstrap_chain(&template(Kind::Pls, 1), &chain, None, &x, Some(&y), None, &o).unwrap();
    let (mut out_of_bag, mut in_fit) = (0, 0);
    for (d, rows) in r.diagnostics.iter().zip(&r.resample_indices).filter(|(d, _)| !d.success) {
        let text = &d.message;
        let start = text.find("row ").unwrap() + 4;
        let row: usize = text[start..text.find(" (0-based)").unwrap()].parse().unwrap();
        // A fit names a row it was given; a transform of the rows left out,
        // one of those.
        if d.error_identifier == NON_POSITIVE {
            out_of_bag += 1;
            assert_eq!(row, 6, "{text}");
            assert!(!rows.contains(&row), "{text}");
        } else {
            in_fit += 1;
            assert!(rows.contains(&row), "{text}");
        }
    }
    assert!(out_of_bag > 0 && in_fit > 0, "{out_of_bag} {in_fit}");
}

#[test]
fn refusals() {
    let (x, y) = beer();
    let o = options(50, 1, IntervalMethod::Percentile);
    let osc =
        Chain::from_json(&CoreValue::parse(r#"[{"step": "OSC", "NumComponents": 1}]"#).unwrap())
            .unwrap();
    let e = run_latent_bootstrap_chain(&template(Kind::Pca, 2), &osc, None, &x, None, None, &o)
        .unwrap_err();
    assert_eq!(e.id, "patworks:preprocessing:MissingResponse");
    let spa = Chain::from_json(
        &CoreValue::parse(r#"[{"step": "SPASelector", "NumVariables": 4}]"#).unwrap(),
    )
    .unwrap();
    let e = run_latent_bootstrap_chain(&template(Kind::Pls, 2), &spa, None, &x, Some(&y), None, &o)
        .unwrap_err();
    assert_eq!(e.id, "patworks:modelSelection:FeatureIdentity");
    let groups = vec![0usize; 3];
    let epo = epo_chain(&x.select_rows(&[0, 1, 2]), 1);
    let e = run_latent_bootstrap_chain(
        &template(Kind::Pls, 2),
        &epo,
        Some(&groups),
        &x,
        Some(&y),
        None,
        &o,
    )
    .unwrap_err();
    assert_eq!(e.id, "patworks:preprocessing:SampleIDsSize");
}

/// The chain's VIPSelector / SRSelector items hold a model fitted on all the
/// rows: refused with their own ids rather than passed through as plain steps.
#[test]
fn prep_chain_items_are_refused() {
    let (x, y) = beer();
    let o = options(5, 1, IntervalMethod::Percentile);
    let groups: Vec<usize> = (0..x.rows).map(|i| i % 4).collect();
    let scores: Vec<String> = (0..x.cols)
        .map(|j| format!("{}", (j % 3) as f64 + 0.5))
        .collect();
    let cases = [
        (
            format!(
                r#"{{"step": "VIPSelector", "threshold": 1, "featureScores": [{}]}}"#,
                scores.join(",")
            ),
            "patworks:modelSelection:FeatureIdentity",
            "VIPSelector",
        ),
        (
            format!(
                r#"{{"step": "SRSelector", "Threshold": 1, "Coef": [{}]}}"#,
                scores.join(",")
            ),
            "patworks:modelSelection:FeatureIdentity",
            "SRSelector",
        ),
    ];
    for (step, id, name) in cases {
        let json = format!(r#"[{{"step": "SNV"}}, {step}]"#);
        let chain = Chain::from_json(&CoreValue::parse(&json).unwrap()).unwrap();
        for kind in [Kind::Pls, Kind::Pca] {
            let yk = matches!(kind, Kind::Pls).then_some(&y[..]);
            let e = run_latent_bootstrap_chain(
                &template(kind, 3),
                &chain,
                Some(&groups),
                &x,
                yk,
                None,
                &o,
            )
            .unwrap_err();
            assert_eq!(e.id, id, "{name} {kind:?}: {}", e.message);
            assert!(e.message.contains(name), "{name}: {}", e.message);
        }
    }
}

/// GroupCenter within groups: each draw centres by the groups of its own rows
/// (bootstrapReplicateTask slices the metadata), so it fails exactly when a row
/// left out is of a group it did not draw; a PCA predicts none and never fails.
#[test]
fn group_centring_fails_where_a_draw_lacks_the_group_of_a_row_left_out() {
    let (n, p) = (12, 7);
    let groups: Vec<usize> = (0..n).map(|i| i / 3).collect();
    let data = (0..n * p).map(|k| ((k * k) as f64 * 0.37).sin() + (k / p / 3) as f64).collect();
    let x = Mat::new(n, p, data).unwrap();
    let y: Vec<f64> = (0..n).map(|i| (i as f64 * 1.3).cos()).collect();
    let chain = |json: &str| Chain::from_json(&CoreValue::parse(json).unwrap()).unwrap();
    let within = chain(r#"[{"step": "GroupCenter"}]"#);
    let mut o = options(60, 3, IntervalMethod::Percentile);
    o.query_x = Some(x.select_rows(&[4, 11]));
    o.query_groups = Some(vec![1, 3]);
    let r = run_latent_bootstrap_chain(&template(Kind::Pls, 1), &within, Some(&groups), &x, Some(&y), None, &o).unwrap();
    let lacks = |rows: &Vec<usize>| groups.iter().any(|g| rows.iter().all(|&r| groups[r] != *g));
    let failed: Vec<bool> = r.resample_indices.iter().map(lacks).collect();
    assert_eq!(r.diagnostics.iter().map(|d| !d.success).collect::<Vec<_>>(), failed);
    assert!(r.num_failed > 0 && r.num_valid > 30, "{} failed", r.num_failed);
    let first = r.diagnostics.iter().find(|d| !d.success).unwrap();
    assert_eq!(first.error_identifier, "patworks:preprocessing:UnseenGroup");

    let centroid = chain(r#"[{"step": "GroupCenter", "unseenGroup": "centroid"}]"#);
    let r = run_latent_bootstrap_chain(&template(Kind::Pls, 1), &centroid, Some(&groups), &x, Some(&y), None, &o).unwrap();
    assert_eq!(r.num_failed, 0);
    let o = options(60, 3, IntervalMethod::Percentile);
    let r = run_latent_bootstrap_chain(&template(Kind::Pca, 1), &within, Some(&groups), &x, None, None, &o).unwrap();
    assert_eq!(r.num_failed, 0);
}

/// Gaps are filled from the rows of each draw by a FittedImputer that is the
/// first step; without one, behind another step, and where they are infinite,
/// the spectra are refused.
#[test]
fn gaps_need_an_imputer_as_the_first_step() {
    let (n, p) = (12, 7);
    let mut data: Vec<f64> = (0..n * p).map(|k| ((k * k) as f64 * 0.37).sin() + 2.0).collect();
    for i in 2..n {
        data[i * p + 3] = f64::NAN;
    }
    let x = Mat::new(n, p, data).unwrap();
    let y: Vec<f64> = (0..n).map(|i| (i as f64 * 1.3).cos()).collect();
    let o = options(60, 3, IntervalMethod::Percentile);
    let run = |json: &str, x: &Mat, kind: Kind| {
        let chain = Chain::from_json(&CoreValue::parse(json).unwrap()).unwrap();
        let y = matches!(kind, Kind::Pls).then_some(&y[..]);
        run_latent_bootstrap_chain(&template(kind, 1), &chain, None, x, y, None, &o)
    };
    for kind in [Kind::Pls, Kind::Pca] {
        let r = run(r#"[{"step": "FittedImputer"}]"#, &x, kind).unwrap();
        let failed: Vec<bool> = r.resample_indices.iter().map(|rows| rows.iter().all(|&i| i > 1)).collect();
        assert_eq!(r.diagnostics.iter().map(|d| !d.success).collect::<Vec<_>>(), failed);
        assert!(r.num_failed > 0);
        let e = run(r#"[{"step": "SNV"}, {"step": "FittedImputer"}]"#, &x, kind).unwrap_err();
        assert_eq!(e.id, "MATLAB:validators:mustBeFinite");
        let mut infinite = x.clone();
        infinite.data[0] = f64::INFINITY;
        let e = run(r#"[{"step": "FittedImputer"}]"#, &infinite, kind).unwrap_err();
        assert_eq!(e.id, "MATLAB:validators:mustBeFinite");
    }
}

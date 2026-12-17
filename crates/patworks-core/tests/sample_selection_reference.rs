//! Kennard-Stone and DUPLEX against an independent NumPy implementation of
//! the published algorithms (tools/make_sample_selection_reference.py), on
//! the beer spectra (raw, SNV, PCA scores, the extract values) and on
//! synthetic data with exact ties and duplicated rows. Indices must agree
//! exactly, through both the stored and the on-demand distance routes.

mod common;

use patworks_core::selection::{
    select_samples, select_samples_with_storage, Included, SelectionMethod, SelectionOptions,
};
use patworks_core::{snv, Mat, Pca};
use serde_json::Value;

fn indices(value: &Value) -> Vec<usize> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_u64().unwrap() as usize)
        .collect()
}

#[test]
fn selections_match_the_numpy_reference_exactly() {
    let fixture = common::load("sample_selection_reference.json");
    let beer = common::load_beer();
    let mut x = common::matrix(&beer["calibration"]["X"]);
    let test = common::matrix(&beer["test"]["X"]);
    x.data.extend_from_slice(&test.data);
    x.rows += test.rows;
    let y: Vec<f64> = ["calibration", "test"]
        .iter()
        .flat_map(|role| common::flat(&beer[role]["y"]))
        .collect();
    let beer_snv = snv(&x).unwrap();
    let data = |name: &str| -> Mat {
        match name {
            "beer" => x.clone(),
            "beer-snv" => beer_snv.clone(),
            "beer-snv-scores5" => Pca::fit(&beer_snv, Some(5)).unwrap().x_scores,
            "beer-y" => Mat::new(y.len(), 1, y.clone()).unwrap(),
            other => common::matrix(&fixture["datasets"][other]),
        }
    };

    let cases = fixture["cases"].as_array().unwrap();
    assert!(cases.len() >= 60);
    let mut failures = Vec::new();
    for case in cases {
        let name = format!(
            "{} {} k={} scale={} groups={} included={}",
            case["data"].as_str().unwrap(),
            case["method"].as_str().unwrap(),
            case["count"],
            case["scale"],
            !case["groups"].is_null(),
            !case["included"].is_null(),
        );
        let x = data(case["data"].as_str().unwrap());
        // Group names to integer codes (any codes will do: equal names, equal codes).
        let codes: Option<Vec<usize>> = case["groups"].as_array().map(|names| {
            let mut seen: Vec<&str> = Vec::new();
            names
                .iter()
                .map(|g| {
                    let g = g.as_str().unwrap();
                    seen.iter().position(|s| *s == g).unwrap_or_else(|| {
                        seen.push(g);
                        seen.len() - 1
                    })
                })
                .collect()
        });
        let included = (!case["included"].is_null()).then(|| indices(&case["included"]));
        let options = SelectionOptions {
            method: SelectionMethod::parse(case["method"].as_str().unwrap()).unwrap(),
            groups: codes.as_deref(),
            included: included.as_deref().map_or(Included::All, Included::Rows),
            scale: case["scale"].as_bool().unwrap(),
        };
        let count = case["count"].as_u64().unwrap() as usize;
        for storage in [None, Some(0)] {
            let s = match storage {
                None => select_samples(&x, count, &options),
                Some(limit) => select_samples_with_storage(&x, count, &options, limit),
            }
            .unwrap();
            let route = if storage.is_some() {
                "on demand"
            } else {
                "stored"
            };
            if s.selection_order != indices(&case["order"]) {
                failures.push(format!(
                    "{name} ({route}): order {:?}, expected {:?}",
                    s.selection_order, case["order"]
                ));
            }
            if s.indices != indices(&case["indices"]) || s.test_indices != indices(&case["test"]) {
                failures.push(format!("{name} ({route}): indices or test set differ"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

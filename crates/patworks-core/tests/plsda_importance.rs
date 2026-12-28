//! VIP and selectivity ratio of PLS-DA and of PLS with several responses:
//! against PATworks' own reference (tests/fixtures/patworks_selection.json,
//! "severalCases": ModelSelectionReferenceTest, chemotools' numbers, with that
//! test's tolerances) and an independent NumPy calculation
//! (tests/fixtures/plsda_importance_reference.json).
//!
//! Tolerance against NumPy: 1e-11 for VIP and for the share s = SR / (1 + SR)
//! of a variable that the projection explains. A ratio is s / (1 - s), so an
//! error of the share comes back multiplied by 1 + SR, and of spectra that are
//! not centred SR reaches ten million.
//!
//! FoldPLSSelector with a PLS-DA as supporting model: FoldPLSSelectorTest
//! (supportsClassificationSupportingModels) and the "selection" of the same
//! NumPy file.

mod common;

use common::{assert_close, chain, flat, load, load_beer, matrix, number};
use patworks_core::class_metrics::Labels;
use patworks_core::feature_selection::{
    pooled_selectivity_ratios, pooled_vip, selectivity_ratios_of, vip_scores,
};
use patworks_core::json::Value as JsonValue;
use patworks_core::pls2::{Algorithm, Pls2};
use patworks_core::plsda::Plsda;
use patworks_core::{Mat, Pls, Pls2Options, SrSelector, VipSelector};
use serde_json::Value;

fn labels(value: &Value) -> Labels {
    Labels::from_json(&JsonValue::parse(&value.to_string()).unwrap()).unwrap()
}

fn options(case: &Value) -> Pls2Options {
    Pls2Options {
        num_components: case["numComponents"].as_u64().unwrap() as usize,
        scale: case["scale"].as_bool().unwrap(),
        algorithm: match case["algorithm"].as_u64() {
            Some(2) => Algorithm::Ikpls2,
            _ => Algorithm::Ikpls1,
        },
    }
}

/// Largest |a - b| / max(1, |b|).
fn relative(a: &[f64], b: &[f64]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b)
        .map(|(a, b)| (a - b).abs() / b.abs().max(1.0))
        .fold(0.0, |m, d| if d.is_nan() { f64::NAN } else { m.max(d) })
}

/// The share a ratio stands for.
fn shares(ratios: &[f64]) -> Vec<f64> {
    ratios.iter().map(|r| r / (1.0 + r)).collect()
}

#[test]
fn selectors_match_patworks_model_selection_reference_test() {
    let fixture = load("patworks_selection.json");
    let block = &fixture["modelSelection"];
    let cases = block["severalCases"].as_array().unwrap();
    assert_eq!(cases.len(), 16);
    let mut classifiers = 0;
    let (mut worst, mut worst_coef) = (0.0f64, 0.0f64);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let data = |key: &str| &block["arrays"][case["data"][key].as_str().unwrap()];
        let mut x = matrix(data("Xtrain"));
        if case["pipelinePrefix"] == "standardScaler" {
            x = chain(r#"[{"step":"StandardScaler"}]"#)
                .fit_transform(&x, &vec![0.0; x.rows], None)
                .unwrap()
                .1;
        }
        let (pls, rank) = if case["modelKind"] == "classification" {
            classifiers += 1;
            let model = Plsda::fit(&x, &labels(data("Ytrain")), &options(case)).unwrap();
            let rank = model.coefficient_rank();
            (model.pls, Some(rank))
        } else {
            let y = matrix(data("Ytrain"));
            (Pls2::fit(&x, &y, &options(case)).unwrap(), None)
        };
        let threshold = number(&case["threshold"]);
        // As in the MATLAB test, SRSelector uses Center=false.
        let fitted = match case["selector"].as_str().unwrap() {
            "VIPSelector" => VipSelector::new(threshold).unwrap().select_pooled(&pls),
            _ => SrSelector::new(threshold, false).unwrap().fit_pooled(
                &pls.coef,
                &matrix(data("Xselector")),
                rank,
            ),
        }
        .unwrap();
        worst = worst.max(assert_close(
            name,
            &fitted.feature_scores,
            &flat(&case["featureScores"]),
            1e-8,
            1e-8,
        ));
        let indices: Vec<usize> = flat(&case["supportIndices"])
            .iter()
            .map(|v| *v as usize)
            .collect();
        assert_eq!(fitted.support_indices(), indices, "{name}: indices");
        assert_eq!(
            fitted.transform(&matrix(data("Xtest"))).unwrap().data,
            flat(&case["selectedTest"]),
            "{name}: selected test"
        );
        worst_coef = worst_coef.max(assert_close(
            name,
            &pls.coef.data,
            &flat(&case["modelCoef"]),
            2e-10,
            2e-9,
        ));
    }
    assert_eq!(classifiers, 2);
    println!("16 cases: scores {worst:.1e} (1e-8), Coef {worst_coef:.1e} (2e-10)");
}

/// The spectra and labels of a model of the NumPy fixture.
fn data_of(name: &str, own: &Value) -> (Mat, Labels) {
    let known = load("plsda_reference.json");
    match name {
        "foldTest" => (
            matrix(&own["foldTest"]["X"]),
            labels(&own["foldTest"]["labels"]),
        ),
        "beer" | "beerTwo" => {
            let columns: Vec<usize> = flat(&known["beer"]["columns"])
                .iter()
                .map(|v| *v as usize)
                .collect();
            let raw = matrix(&load_beer()["calibration"]["X"]);
            let window = Mat::new(
                raw.rows,
                columns.len(),
                (0..raw.rows)
                    .flat_map(|i| columns.iter().map(|&j| raw.get(i, j)).collect::<Vec<_>>())
                    .collect(),
            )
            .unwrap();
            let x = chain(r#"[{"step":"SNV"}]"#)
                .fit_transform(&window, &vec![0.0; raw.rows], None)
                .unwrap()
                .1;
            let Labels::Text(three) = labels(&known["beer"]["calibrationLabels"]) else {
                panic!("text labels")
            };
            let named = three
                .into_iter()
                .map(|v| {
                    if name == "beerTwo" && v != "low" {
                        "other".into()
                    } else {
                        v
                    }
                })
                .collect();
            (x, Labels::Text(named))
        }
        _ => (matrix(&known[name]["X"]), labels(&known[name]["labels"])),
    }
}

#[test]
fn vip_and_selectivity_ratio_match_numpy_for_plsda() {
    let own = load("plsda_importance_reference.json");
    let models = own["models"].as_array().unwrap();
    assert_eq!(models.len(), 25);
    let mut worst = 0.0f64;
    for case in models {
        let name = case["name"].as_str().unwrap();
        let (x, y) = data_of(case["data"].as_str().unwrap(), &own);
        let model = Plsda::fit(&x, &y, &options(case)).unwrap();
        let rank = model.coefficient_rank();
        assert_eq!(rank as u64, case["rank"].as_u64().unwrap(), "{name}: rank");
        let vip = pooled_vip(&model.pls);
        let mean_square = vip.iter().map(|v| v * v).sum::<f64>() / vip.len() as f64;
        assert!((mean_square - 1.0).abs() <= 1e-12, "{name}: mean VIP^2");
        for (key, actual) in [
            ("vip", vip),
            ("explainedY", model.pls.explained_y_variance_ratio.clone()),
            (
                "sr",
                pooled_selectivity_ratios(&model.pls.coef, &x, true, Some(rank)).unwrap(),
            ),
            (
                "srUncentred",
                pooled_selectivity_ratios(&model.pls.coef, &x, false, Some(rank)).unwrap(),
            ),
        ] {
            let expected = flat(&case[key]);
            let d = if key.starts_with("sr") {
                let above = |v: &[f64]| v.iter().map(|r| *r > 1.0).collect::<Vec<_>>();
                assert_eq!(above(&actual), above(&expected), "{name}: {key} above 1");
                relative(&shares(&actual), &shares(&expected))
            } else {
                relative(&actual, &expected)
            };
            assert!(d <= 1e-11, "{name}: {key} {d:e}");
            worst = worst.max(d);
        }
        if model.num_classes() == 2 {
            // Two routes: one direction, that of either class alone.
            for k in 0..2 {
                let one = selectivity_ratios_of(model.pls.coef.row(k), &x, true).unwrap();
                let both = pooled_selectivity_ratios(&model.pls.coef, &x, true, Some(1)).unwrap();
                assert!(relative(&both, &one) <= 1e-10, "{name}: class {k}");
            }
        }
    }
    println!(
        "{} PLS-DA models against NumPy: {worst:.1e} (limit 1e-11)",
        models.len()
    );
}

#[test]
fn several_responses_are_pooled_and_dependent_ones_count_once() {
    // PLSVIPAlgorithmTest.multiResponseVIPIsPooledInTheSelectorPerResponseInBootstrap.
    let own = load("plsda_importance_reference.json");
    let case = &own["responses"];
    let x = matrix(&case["X"]);
    let options = Pls2Options {
        num_components: 3,
        ..Pls2Options::default()
    };
    let model = Pls2::fit(&x, &matrix(&case["Y"]), &options).unwrap();
    let vip = pooled_vip(&model);
    assert!(relative(&vip, &flat(&case["vip"])) <= 1e-12);
    let each = matrix(&case["vipPerResponse"]);
    for k in 0..2 {
        assert!(
            relative(&vip, &each.column(k)) > 1e-3,
            "pooled, not response {k}'s"
        );
    }
    let sr = pooled_selectivity_ratios(&model.coef, &x, true, None).unwrap();
    assert!(relative(&sr, &flat(&case["sr"])) <= 1e-10);
    let dependent = &case["dependent"];
    let model = Pls2::fit(&x, &matrix(&dependent["Y"]), &options).unwrap();
    assert!(relative(&pooled_vip(&model), &flat(&dependent["vip"])) <= 1e-12);
    let sr = pooled_selectivity_ratios(&model.coef, &x, true, None).unwrap();
    assert!(relative(&sr, &flat(&dependent["sr"])) <= 1e-10);
}

#[test]
fn one_response_gives_the_numbers_of_the_functions_for_one() {
    let own = load("plsda_importance_reference.json");
    let x = matrix(&own["responses"]["X"]);
    let y = matrix(&own["responses"]["Y"]).column(0);
    let one = Pls::fit(&x, &y, 3, false).unwrap();
    let options = Pls2Options {
        num_components: 3,
        ..Pls2Options::default()
    };
    let same = Pls2::fit(&x, &Mat::new(x.rows, 1, y).unwrap(), &options).unwrap();
    assert!(relative(&pooled_vip(&same), &vip_scores(&one)) <= 1e-12);
    for center in [true, false] {
        let a = pooled_selectivity_ratios(&same.coef, &x, center, None).unwrap();
        let b = selectivity_ratios_of(&one.coef, &x, center).unwrap();
        assert!(relative(&a, &b) <= 1e-12);
    }
}

#[test]
fn ratios_do_not_depend_on_units_or_on_the_names_of_the_classes() {
    let own = load("plsda_importance_reference.json");
    let (x, y) = data_of("synthetic", &own);
    let Labels::Text(names) = &y else {
        panic!("text labels")
    };
    let swapped = names
        .iter()
        .map(|v| {
            if v == "class1" {
                "z".to_string()
            } else {
                v.clone()
            }
        })
        .collect();
    let options = Pls2Options {
        num_components: 3,
        ..Pls2Options::default()
    };
    let scores = |x: &Mat, y: &Labels| {
        let model = Plsda::fit(x, y, &options).unwrap();
        let rank = Some(model.coefficient_rank());
        let sr = pooled_selectivity_ratios(&model.pls.coef, x, true, rank).unwrap();
        (pooled_vip(&model.pls), sr)
    };
    let (vip, sr) = scores(&x, &y);
    let (vip2, sr2) = scores(&x, &Labels::Text(swapped));
    assert!(relative(&vip2, &vip) <= 1e-12 && relative(&sr2, &sr) <= 1e-12);
    // Tiny and huge spectra: the same model, the same ratios.
    let model = Plsda::fit(&x, &y, &options).unwrap();
    for unit in [1e-150, 1e150] {
        let other = Mat::new(x.rows, x.cols, x.data.iter().map(|v| v * unit).collect()).unwrap();
        let ratios = pooled_selectivity_ratios(&model.pls.coef, &other, true, Some(2)).unwrap();
        assert!(relative(&ratios, &sr) <= 1e-12, "unit {unit}");
    }
}

#[test]
fn a_model_of_one_class_has_no_importance() {
    let own = load("plsda_importance_reference.json");
    let (x, _) = data_of("foldTest", &own);
    let y = Labels::Text(vec!["a".into(); x.rows]);
    let model = Plsda::fit(&x, &y, &Pls2Options::default()).unwrap();
    assert_eq!(model.coefficient_rank(), 0);
    let kept = VipSelector::default().select_pooled(&model.pls).unwrap();
    assert!(kept.feature_scores.iter().all(|v| v.is_nan()) && kept.num_features_out() == 0);
    let refused = SrSelector::default().fit_pooled(&model.pls.coef, &x, Some(0));
    assert_eq!(refused.unwrap_err().id, "MATLAB:svd:matrixWithNaNInf");
    // The checks of the data come first, as PATworks' matrix() does.
    let narrow = Mat::new(2, 2, vec![1.0, 2.0, 3.0, 4.0]).unwrap();
    assert_eq!(
        pooled_selectivity_ratios(&model.pls.coef, &narrow, true, None)
            .unwrap_err()
            .id,
        "patworks:estimator:FeatureMismatch"
    );
}

#[test]
fn the_rank_keeps_rounding_out_of_the_ratios() {
    // Made-up sets of 2 to 6 classes and 1 to 5 components: beyond
    // min(classes - 1, components) the scores X Coef' have only rounding, close
    // to the 1e-15 where PATworks' numpyPinv cuts. With the rank given it
    // counts for nothing.
    let mut beyond = 0.0f64;
    let shapes = [(2, 1), (2, 3), (3, 1), (3, 2), (4, 2), (6, 5), (6, 2)];
    for seed in 0..70 {
        let (classes, count) = shapes[seed % shapes.len()];
        let (n, p) = (40, 30);
        let mut state = 88_172_645_463_325_252u64 + seed as u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state as f64 / u64::MAX as f64 - 0.5
        };
        let mut x = Mat::zeros(n, p);
        for i in 0..n {
            let mut level = 100.0;
            for j in 0..p {
                level += next();
                x.data[i * p + j] = level + if j / 4 == i % classes { 1.0 } else { 0.0 };
            }
        }
        let y = Labels::Numeric((0..n).map(|i| (i % classes) as f64).collect());
        let options = Pls2Options {
            num_components: count,
            ..Pls2Options::default()
        };
        let model = Plsda::fit(&x, &y, &options).unwrap();
        let rank = model.coefficient_rank();
        assert_eq!(rank, count.min(classes - 1));
        let coef = &model.pls.coef;
        let once = pooled_selectivity_ratios(coef, &x, true, Some(rank)).unwrap();
        // All classes but one span the same directions, without a dependent one;
        // and without the rank the cut of MATLAB's pinv finds it here.
        let fewer = Mat::new(classes - 1, p, coef.data[..(classes - 1) * p].to_vec()).unwrap();
        let independent = pooled_selectivity_ratios(&fewer, &x, true, Some(rank)).unwrap();
        let found = pooled_selectivity_ratios(coef, &x, true, None).unwrap();
        assert!(
            relative(&once, &independent) <= 1e-9 && relative(&once, &found) <= 1e-9,
            "{classes} classes, {count} components"
        );
        let means = x.column_means();
        let scores = (0..n)
            .flat_map(|i| (0..classes).map(move |k| (i, k)).collect::<Vec<_>>())
            .map(|(i, k)| {
                (0..p)
                    .map(|j| (x.get(i, j) - means[j]) * coef.get(k, j))
                    .sum()
            })
            .collect();
        let values = patworks_core::svd::svd_econ(&Mat::new(n, classes, scores).unwrap()).s;
        beyond = beyond.max(values[rank] / values[0]);
    }
    println!("largest singular value beyond the rank: {beyond:.1e} of the largest");
}

#[test]
fn responses_that_depend_on_each_other_are_counted_to_their_rounding() {
    let (n, p) = (24, 12);
    let mut state = 88_172_645_463_325_252u64;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state as f64 / u64::MAX as f64 - 0.5
    };
    let x = Mat::new(n, p, (0..n * p).map(|_| next()).collect()).unwrap();
    let pairs: Vec<[f64; 2]> = (0..n)
        .map(|_| [20.0 + 5.0 * next(), 3.0 * next()])
        .collect();
    let rank = |third: &mut dyn FnMut(f64, f64) -> f64, units: [f64; 3], count: usize| {
        let y = pairs
            .iter()
            .flat_map(|[a, b]| [a * units[0], b * units[1], third(*a, *b) * units[2]])
            .collect();
        let y = Mat::new(n, 3, y).unwrap();
        let of = |scale| {
            let options = Pls2Options {
                num_components: count,
                scale,
                ..Pls2Options::default()
            };
            Pls2::fit(&x, &y, &options).unwrap().coefficient_rank()
        };
        assert_eq!(of(false), of(true));
        of(false)
    };
    let one = [1.0; 3];
    for units in [one, [1e-6, 40.0, 7e5]] {
        assert_eq!(rank(&mut |a, b| 100.0 - a - b, units, 6), 2);
        assert_eq!(rank(&mut |a, b| 1e6 + 0.3 * a - 7.0 * b, units, 6), 2);
        assert_eq!(rank(&mut |_, _| 1000.1, units, 6), 2);
        assert_eq!(
            rank(&mut |a, b| (1e6 * (100.0 - a - b)).round() / 1e6, units, 6),
            3
        );
        assert_eq!(rank(&mut |a, b| 100.0 - a - b, units, 1), 1);
    }
    let mut own = 0.0;
    assert_eq!(
        rank(
            &mut |_, _| {
                own = (own + 0.37) % 1.0;
                1e-9 * own
            },
            one,
            6
        ),
        3
    );
}

/// A FoldPLSSelector step with a PLS-DA behind it.
fn class_selector(method: &str, cut: &str, model: &str) -> String {
    format!(
        r#"[{{"step":"FoldPLSSelector","Method":"{method}",{cut},"SupportModel":{{"op":"plsda",{model}}}}}]"#
    )
}

/// The class of every row as its place among the sorted classes.
fn codes(labels: &Labels) -> Vec<f64> {
    let (_, codes) = labels.classes_and_codes();
    codes.iter().map(|&c| c as f64).collect()
}

#[test]
fn selector_with_a_plsda_support_is_that_of_the_fitted_model() {
    // FoldPLSSelectorTest.supportsClassificationSupportingModels, AbsTol=0:
    // "low" and "high" about the median, 2 components, Threshold=0.
    let own = load("plsda_importance_reference.json");
    let x = matrix(&own["foldTest"]["X"]);
    let y = labels(&own["foldTest"]["labels"]);
    let options = Pls2Options::default();
    let model = Plsda::fit(&x, &y, &options).unwrap();
    for (method, expected) in [
        ("vip", pooled_vip(&model.pls)),
        (
            "sr",
            pooled_selectivity_ratios(&model.pls.coef, &x, true, Some(1)).unwrap(),
        ),
    ] {
        let steps = class_selector(method, r#""Threshold":0"#, r#""NumComponents":2"#);
        let (fitted, _) = chain(&steps).fit_transform(&x, &codes(&y), None).unwrap();
        let selector = &fitted.selectors[0];
        assert_eq!(selector.scores, expected, "{method}");
        assert!(selector.mask.iter().all(|kept| *kept), "{method}");
    }
}

#[test]
fn selector_with_a_plsda_support_matches_numpy_in_every_fold() {
    let own = load("plsda_importance_reference.json");
    let cases = own["selection"].as_array().unwrap();
    assert_eq!(cases.len(), 6);
    let mut worst = 0.0f64;
    for case in cases {
        let (x, y) = data_of(case["data"].as_str().unwrap(), &own);
        let method = case["method"].as_str().unwrap();
        let cut = match case["topK"].as_u64() {
            Some(k) => format!(r#""TopK":{k}"#),
            None => format!(r#""Threshold":{}"#, case["threshold"]),
        };
        let what = format!("{} {method} {cut}", case["data"]);
        let of =
            |value: &Value| -> Vec<usize> { flat(value).iter().map(|v| *v as usize).collect() };
        for algorithm in [1, 2] {
            let model = format!(
                r#""NumComponents":{},"Scale":{},"Algorithm":{algorithm}"#,
                case["supportComponents"], case["scale"]
            );
            let selector = chain(&class_selector(method, &cut, &model));
            let (all, _) = selector.fit_transform(&x, &codes(&y), None).unwrap();
            let (got, expected) = (&all.selectors[0].scores, flat(&case["scores"]));
            let d = match method {
                "sr" => relative(&shares(got), &shares(&expected)),
                _ => relative(got, &expected),
            };
            assert!(d <= 1e-11, "{what}: {d:e}");
            worst = worst.max(d);
            assert_eq!(all.layout.columns, Some(of(&case["kept"])), "{what}");
            for (f, kept) in case["foldKept"].as_array().unwrap().iter().enumerate() {
                let train: Vec<usize> = (0..x.rows).filter(|i| i % 5 != f).collect();
                let (fold, _) = selector
                    .fit_transform(&x.select_rows(&train), &codes(&y.select(&train)), None)
                    .unwrap();
                assert_eq!(fold.layout.columns, Some(of(kept)), "{what}, fold {f}");
            }
        }
    }
    println!("6 selectors against NumPy: {worst:.1e} (limit 1e-11)");
}

#[test]
fn a_plsda_support_is_written_out_and_refused_where_patworks_refuses_it() {
    let given = chain(&class_selector(
        "sr",
        r#""TopK":3"#,
        r#""components":1,"version":1"#,
    ));
    let written = given.to_json();
    assert_eq!(
        written.to_json(),
        r#"[{"step":"FoldPLSSelector","Method":"sr","TopK":3,"SupportModel":{"op":"plsda","NumComponents":1,"Scale":false,"Algorithm":1}}]"#
    );
    assert_eq!(chain(&written.to_json()), given);
    // A PLS is written as before.
    assert!(!chain(r#"[{"step":"FoldPLSSelector"}]"#)
        .to_json()
        .to_json()
        .contains("op"));
    let refused = |steps: &str| {
        patworks_core::supervised_pipeline::Chain::from_json(&JsonValue::parse(steps).unwrap())
            .unwrap_err()
            .id
    };
    const MODEL: &str = "patworks:featureSelection:InvalidSupportingModel";
    let two = r#""NumComponents":2"#;
    assert_eq!(
        refused(&class_selector("coefficient", r#""TopK":3"#, two)),
        MODEL
    );
    assert_eq!(
        refused(&class_selector("vip", r#""TopK":3"#, r#""Algorithm":3"#)),
        "patworks:featureSelection:InvalidOption"
    );
    assert_eq!(
        refused(&class_selector("vip", r#""TopK":3"#, r#""missingX":"em""#)),
        "patworks:featureSelection:InvalidOption"
    );
    // What is no class code is no class; a single class separates nothing.
    let x = matrix(&load("plsda_importance_reference.json")["foldTest"]["X"]);
    let selector = chain(&class_selector("vip", r#""Threshold":0"#, two));
    let fails = |y: Vec<f64>| selector.fit_transform(&x, &y, None).unwrap_err().id;
    let no_labels = "patworks:classification:InvalidLabels";
    assert_eq!(fails(vec![0.5; x.rows]), no_labels);
    assert_eq!(fails(vec![f64::NAN; x.rows]), no_labels);
    assert_eq!(
        fails(vec![1.0; x.rows]),
        "patworks:featureSelection:NoFeaturesSelected"
    );
}

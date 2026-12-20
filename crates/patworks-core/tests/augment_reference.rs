//! Augmentation, MultiwayPCA and the design-of-experiments numerics against
//! the independent NumPy/SciPy reference `augment_reference.json`
//! (tools/make_augment_reference.py): the stream against NumPy's legacy
//! RandomState, every augmenter and padding mode, MultiwayPCA in three sample
//! modes, model matrices, OLS response surfaces with Student-t intervals,
//! design diagnostics, desirability and ASCA. tools/check_augment.mjs runs
//! the same cases through the JavaScript API, and PATworks' own test cases.

mod common;

use common::{flat, load, matrix, max_abs_diff};
use patworks_core::augment::{Augmenter, RandomState};
use patworks_core::doe::{self, Factor, FactorKind, Goal, Model, ResponseSurface};
use patworks_core::json::Value as Json;
use patworks_core::multiway::MultiwayPca;
use patworks_core::Mat;
use serde_json::Value;

fn max_rel_diff(actual: &[f64], expected: &[f64]) -> f64 {
    assert_eq!(actual.len(), expected.len());
    actual
        .iter()
        .zip(expected)
        .map(|(a, e)| (a - e).abs() / e.abs().max(1.0))
        .fold(0.0, f64::max)
}

#[test]
fn stream_matches_numpy_legacy_random_state() {
    let r = load("augment_reference.json");
    for c in r["streams"].as_array().unwrap() {
        let seed = c["seed"].as_f64().unwrap() as u32;
        let mut s = RandomState::new(seed);
        assert_eq!(
            s.uniform(0.0, 1.0, 6).unwrap(),
            flat(&c["uniform"]),
            "seed {seed}: uniform"
        );
        let mut s = RandomState::new(seed);
        assert!(max_rel_diff(&s.normal(0.0, 1.0, 7).unwrap(), &flat(&c["normal"])) <= 1e-15);
        let mut s = RandomState::new(seed);
        let mut mixed = s.normal(0.0, 1.0, 3).unwrap();
        mixed.extend(s.uniform(0.0, 1.0, 2).unwrap());
        mixed.extend(s.normal(0.0, 1.0, 2).unwrap());
        assert!(
            max_rel_diff(&mixed, &flat(&c["mixed"])) <= 1e-15,
            "seed {seed}: spare normal"
        );
        let mut s = RandomState::new(seed);
        assert!(max_rel_diff(&s.exponential(1.5, 5).unwrap(), &flat(&c["exponential"])) <= 1e-15);
        let mut s = RandomState::new(seed);
        assert_eq!(
            s.poisson(&flat(&c["rates"])).unwrap(),
            flat(&c["poisson"]),
            "seed {seed}: poisson"
        );
        let mut s = RandomState::new(seed);
        assert_eq!(
            s.randint(-5.0, 8.0, 12).unwrap(),
            flat(&c["integers"]),
            "seed {seed}: randint"
        );
    }
}

/// serde_json value to the crate's JSON (option names as the fixture has them).
fn to_json(value: &Value) -> Json {
    Json::parse(&value.to_string()).unwrap()
}

#[test]
fn augmenters_match_their_definitions() {
    let r = load("augment_reference.json");
    for c in r["augmenters"].as_array().unwrap() {
        let mut options = c["options"].as_object().unwrap().clone();
        options.insert("op".into(), c["op"].clone());
        let augmenter = Augmenter::from_json(&to_json(&Value::Object(options))).unwrap();
        let mut stream = RandomState::new(c["seed"].as_f64().unwrap() as u32);
        let out = augmenter.transform(&matrix(&c["X"]), &mut stream).unwrap();
        let worst = max_rel_diff(&out.data, &flat(&c["expected"]));
        assert!(worst <= 1e-13, "{} {}: {worst}", c["op"], c["options"]);
    }
}

#[test]
fn multiway_pca_matches_numpy_unfolding() {
    let r = load("augment_reference.json");
    for c in r["multiway"].as_array().unwrap() {
        let shape: Vec<usize> = flat(&c["shape"]).iter().map(|&d| d as usize).collect();
        let new_shape: Vec<usize> = flat(&c["newShape"]).iter().map(|&d| d as usize).collect();
        let k = c["numComponents"].as_f64().unwrap() as usize;
        let mode = c["sampleMode"].as_f64().unwrap() as usize;
        let m = MultiwayPca::fit(&flat(&c["data"]), &shape, k, mode).unwrap();
        assert!(max_abs_diff(&m.pca.explained_variance, &flat(&c["explainedVariance"])) <= 1e-11);
        let d = m.diagnostics(&flat(&c["newData"]), &new_shape).unwrap();
        let mut q_t2 = d.q_residuals.clone();
        q_t2.extend(&d.hotelling_t2);
        let mut expected = flat(&c["qResiduals"]);
        expected.extend(flat(&c["hotellingT2"]));
        assert!(
            max_abs_diff(&q_t2, &expected) <= 1e-10,
            "mode {mode}: Q, T2"
        );
        assert!(
            max_abs_diff(&d.reconstruction, &flat(&c["reconstruction"])) <= 1e-11,
            "mode {mode}: reconstruction"
        );
        assert_eq!(d.reconstruction_shape, new_shape);
    }
}

/// FactorSchema.encode for the fixtures' schemas.
fn coded(schema: &Value, runs: &Value) -> (Mat, Vec<Factor>) {
    let names: Vec<&str> = schema["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let types: Vec<&str> = schema
        .get("types")
        .and_then(Value::as_array)
        .map_or(vec!["continuous"; names.len()], |t| {
            t.iter().map(|v| v.as_str().unwrap()).collect()
        });
    let n = runs[names[0]].as_array().unwrap().len();
    let mut columns = Vec::new();
    let mut factors = Vec::new();
    for (k, name) in names.iter().enumerate() {
        let values = runs[*name].as_array().unwrap();
        match types[k] {
            "categorical" => {
                let levels: Vec<String> = schema["levels"][k]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect();
                columns.push(
                    values
                        .iter()
                        .map(|v| {
                            (levels
                                .iter()
                                .position(|l| l == v.as_str().unwrap())
                                .unwrap()
                                + 1) as f64
                        })
                        .collect(),
                );
                factors.push(Factor {
                    name: name.to_string(),
                    kind: FactorKind::Categorical(levels),
                });
            }
            "mixture" => {
                columns.push(values.iter().map(|v| v.as_f64().unwrap()).collect());
                factors.push(Factor {
                    name: name.to_string(),
                    kind: FactorKind::Mixture("mixture".into()),
                });
            }
            _ => {
                let (lo, hi) = (
                    schema["bounds"][k][0].as_f64().unwrap(),
                    schema["bounds"][k][1].as_f64().unwrap(),
                );
                columns.push(
                    values
                        .iter()
                        .map(|v| 2.0 * (v.as_f64().unwrap() - lo) / (hi - lo) - 1.0)
                        .collect(),
                );
                factors.push(Factor {
                    name: name.to_string(),
                    kind: FactorKind::Continuous,
                });
            }
        }
    }
    (Mat::from_columns(n, &columns), factors)
}

#[test]
fn response_surfaces_and_diagnostics_match_numpy() {
    let r = load("augment_reference.json");
    let d = &r["doe"];
    let (z, factors) = coded(&d["schema"], &d["runs"]);
    let m = doe::model_matrix(&z, &factors, Model::Quadratic, None).unwrap();
    assert!(max_abs_diff(&m.matrix.data, &flat(&d["matrix"])) <= 1e-15);
    let names: Vec<&str> = d["termNames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(m.term_names, names);
    let fit = ResponseSurface::fit(&m.matrix, &matrix(&d["y"])).unwrap();
    assert!(max_abs_diff(&fit.coefficients.data, &flat(&d["coefficients"])) <= 1e-12);
    assert!(max_abs_diff(&fit.residual_variance, &flat(&d["residualVariance"])) <= 1e-14);
    assert_eq!(fit.dfe as f64, d["dfe"].as_f64().unwrap());
    let (za, _) = coded(&d["schema"], &d["at"]);
    let at = doe::model_matrix(&za, &factors, Model::Quadratic, None)
        .unwrap()
        .matrix;
    for iv in d["intervals"].as_array().unwrap() {
        let p = fit
            .predict(
                &at,
                iv["confidence"].as_f64().unwrap(),
                iv["interval"].as_str().unwrap() == "prediction",
            )
            .unwrap();
        assert!((p.critical_value - iv["critical"].as_f64().unwrap()).abs() <= 1e-12);
        assert!(max_abs_diff(&p.lower.data, &flat(&iv["lower"])) <= 1e-11);
        assert!(max_abs_diff(&p.upper.data, &flat(&iv["upper"])) <= 1e-11);
        assert!(max_abs_diff(&p.leverage, &flat(&d["leverage"])) <= 1e-12);
    }
    let diag = doe::design_diagnostics(&m.matrix, Some(&at)).unwrap();
    let e = &d["diagnostics"];
    assert_eq!(diag.rank as f64, e["rank"].as_f64().unwrap());
    assert!(max_abs_diff(&diag.singular_values, &flat(&e["singularValues"])) <= 1e-12);
    assert!(max_abs_diff(&diag.leverage, &flat(&e["leverage"])) <= 1e-12);
    assert!((diag.log_det_information - e["logDetInformation"].as_f64().unwrap()).abs() <= 1e-10);
    assert!(
        max_abs_diff(
            &diag.normalized_term_gram.data,
            &flat(&e["normalizedTermGram"])
        ) <= 1e-14
    );
    // An aliased sub-design: the null space as a projector.
    let (zs, _) = coded(&d["schema"], &d["aliased"]["runs"]);
    let ms = doe::model_matrix(&zs, &factors, Model::Quadratic, None)
        .unwrap()
        .matrix;
    let ds = doe::design_diagnostics(&ms, None).unwrap();
    let a = &ds.alias_directions;
    let mut projector = vec![0.0; a.rows * a.rows];
    for i in 0..a.rows {
        for j in 0..a.rows {
            projector[i * a.rows + j] = (0..a.cols).map(|k| a.get(i, k) * a.get(j, k)).sum();
        }
    }
    assert!(!ds.is_full_rank);
    assert!(max_abs_diff(&projector, &flat(&d["aliased"]["aliasProjector"])) <= 1e-10);
    assert_eq!(
        ResponseSurface::fit(&ms, &Mat::zeros(ms.rows, 1))
            .unwrap_err()
            .id,
        "patworks:doe:RankDeficient"
    );
    // A mixture group with a process factor.
    let mx = &d["mixture"];
    let (zm, fm) = coded(&mx["schema"], &mx["runs"]);
    let mm = doe::model_matrix(&zm, &fm, Model::Interactions, None).unwrap();
    assert!(max_abs_diff(&mm.matrix.data, &flat(&mx["matrix"])) <= 1e-15);
    assert_eq!(mm.dropped_mixture_factors, vec!["Acetone".to_string()]);
}

#[test]
fn desirability_matches_its_definition() {
    let r = load("augment_reference.json");
    let c = &r["desirability"];
    let targets = flat(&c["targets"]);
    let goals: Vec<Goal> = c["goals"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(k, g)| match g.as_str().unwrap() {
            "maximize" => Goal::Maximize,
            "minimize" => Goal::Minimize,
            _ => Goal::Target(targets[k]),
        })
        .collect();
    let b = flat(&c["bounds"]);
    let bounds: Vec<[f64; 2]> = (0..goals.len()).map(|k| [b[2 * k], b[2 * k + 1]]).collect();
    let (overall, individual) = doe::desirability(
        &matrix(&c["prediction"]),
        &goals,
        &bounds,
        &flat(&c["weights"]),
        &flat(&c["importance"]),
    )
    .unwrap();
    assert!(max_abs_diff(&individual.data, &flat(&c["individual"])) <= 1e-14);
    assert!(max_abs_diff(&overall, &flat(&c["overall"])) <= 1e-14);
}

#[test]
fn asca_matches_numpy() {
    let r = load("augment_reference.json");
    for c in r["asca"].as_array().unwrap() {
        let x = matrix(&c["X"]);
        let mut codes = Vec::new();
        let mut levels = Vec::new();
        for name in ["Factor", "Shift"] {
            let values: Vec<String> = c["design"][name]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.to_string())
                .collect();
            let mut seen: Vec<String> = Vec::new();
            codes.push(
                values
                    .iter()
                    .map(|v| {
                        if !seen.contains(v) {
                            seen.push(v.clone());
                        }
                        seen.iter().position(|s| s == v).unwrap()
                    })
                    .collect::<Vec<usize>>(),
            );
            levels.push(seen.len());
        }
        let a = doe::asca(&x, &codes, &levels, 2, c["scale"].as_bool().unwrap()).unwrap();
        assert!((a.total_sum_squares - c["totalSumSquares"].as_f64().unwrap()).abs() <= 1e-12);
        let cells: Vec<f64> = a.cell_index.iter().map(|&k| (k + 1) as f64).collect();
        assert_eq!(cells, flat(&c["cellIndex"]));
        for (got, e) in a.effects.iter().zip(c["effects"].as_array().unwrap()) {
            assert!(max_abs_diff(&got.matrix.data, &flat(&e["matrix"])) <= 1e-12);
            assert!((got.sum_squares - e["sumSquares"].as_f64().unwrap()).abs() <= 1e-12);
            assert_eq!(
                got.num_components as f64,
                e["numComponents"].as_f64().unwrap()
            );
            assert!(max_abs_diff(&got.singular_values, &flat(&e["singularValues"])) <= 1e-12);
            let k = got.num_components;
            let mut approx = vec![0.0; x.rows * x.cols];
            for i in 0..x.rows {
                for j in 0..x.cols {
                    approx[i * x.cols + j] = (0..k)
                        .map(|q| got.scores.get(i, q) * got.loadings.get(j, q))
                        .sum();
                }
            }
            assert!(max_abs_diff(&approx, &flat(&e["approximation"])) <= 1e-11);
        }
    }
}

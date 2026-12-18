//! CLS, PACLS and MCR against PATworks' own test cases
//! (`mixture_patworks.json`, written by tools/extract_mixture_fixtures.py from
//! NativeMixturesTest.m, MixtureCalibrationFreeTest.m,
//! IterativeOptimizationTest.m, NativeNumericalStressTest.m,
//! NativeModelIntegrationTest.m and CoreReviewFixesTest.m): closed forms,
//! exhaustive-search oracles, properties and error ids, with the tests'
//! tolerances. The pipeline checks run in tools/check_mixture.mjs (pipelines
//! are JavaScript).

mod common;

use common::flat;
use patworks_core::mixture::{Cls, ClsAlgorithm, ClsOptions, Mcr, McrOptions, Pacls, PaclsOptions};
use patworks_core::{Error, Mat};
use serde_json::{Map, Value};

fn resolve(value: &Value, table: &Map<String, Value>) -> Value {
    match value {
        Value::Object(o) if o.contains_key("$m") => table[o["$m"].as_str().unwrap()].clone(),
        Value::Object(o) => Value::Object(
            o.iter()
                .map(|(k, v)| (k.clone(), resolve(v, table)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(|v| resolve(v, table)).collect()),
        other => other.clone(),
    }
}

fn mat(value: &Value) -> Mat {
    let rows = value.as_array().unwrap();
    let cols = rows[0].as_array().map_or(1, |r| r.len());
    Mat::new(rows.len(), cols, flat(value)).unwrap()
}

fn opt<'a>(o: &'a Value, key: &str) -> Option<&'a Value> {
    o.get(key)
}

fn bools(v: &Value) -> Vec<bool> {
    match v {
        Value::Bool(b) => vec![*b],
        Value::Array(a) => a.iter().map(|b| b.as_bool().unwrap()).collect(),
        _ => panic!("booleans"),
    }
}

fn cls_options(o: &Value) -> ClsOptions {
    let d = ClsOptions::default();
    ClsOptions {
        algorithm: opt(o, "algorithm").map_or(d.algorithm, |v| {
            ClsAlgorithm::parse(v.as_str().unwrap()).unwrap()
        }),
        pure_spectra: opt(o, "pureSpectra").map(mat),
        nonnegative_components: opt(o, "nonnegativeComponents").map(bools),
        estimate_scale: opt(o, "estimateScale").map_or(false, |v| v.as_bool().unwrap()),
        condition_tolerance: opt(o, "conditionTolerance")
            .map_or(d.condition_tolerance, |v| v.as_f64().unwrap()),
        ..d
    }
}

fn pacls_options(o: &Value) -> PaclsOptions {
    let d = PaclsOptions::default();
    PaclsOptions {
        pure_spectra: opt(o, "pureSpectra").map(mat),
        augmentation: opt(o, "augmentation").map(mat),
        num_augmentation_components: opt(o, "numAugmentationComponents")
            .map(|v| v.as_f64().unwrap() as usize),
        num_residual_components: opt(o, "numResidualComponents")
            .map_or(0, |v| v.as_f64().unwrap() as usize),
        ..d
    }
}

fn mcr_options(o: &Value, factor: f64) -> McrOptions {
    let d = McrOptions::default();
    let scaled = |v: &Value| {
        let mut m = mat(v);
        m.data.iter_mut().for_each(|x| *x *= factor);
        m
    };
    McrOptions {
        num_components: opt(o, "numComponents").map_or(2, |v| v.as_f64().unwrap() as usize),
        initial_spectra: opt(o, "initialSpectra").map(scaled),
        known_spectra: opt(o, "knownSpectra").map(scaled),
        concentration_nonnegative: opt(o, "concentrationNonnegative").map_or(vec![true], bools),
        spectrum_nonnegative: opt(o, "spectrumNonnegative").map_or(vec![true], bools),
        closure: opt(o, "closure").map_or(false, |v| v.as_bool().unwrap()),
        max_iterations: opt(o, "maxIterations").map_or(200, |v| v.as_f64().unwrap() as usize),
        tolerance: opt(o, "tolerance").map_or(d.tolerance, |v| v.as_f64().unwrap()),
        seed: opt(o, "seed").map_or(0, |v| v.as_f64().unwrap() as u32),
        num_starts: opt(o, "numStarts").map_or(1, |v| v.as_f64().unwrap() as usize),
        ..d
    }
}

enum Model {
    Cls(Cls),
    Pacls(Pacls),
    Mcr(Mcr),
}

/// Fields of a prediction, by the fixture's names.
struct Out {
    concentrations: Mat,
    reconstruction: Mat,
    residuals: Mat,
    q: Vec<f64>,
    scale: Vec<f64>,
    selected: Vec<f64>,
}

impl Model {
    fn fit(kind: &str, o: &Value, x: Option<&Mat>, c: Option<&Mat>) -> Result<Model, Error> {
        Ok(match kind {
            "CLS" => Model::Cls(Cls::fit(x.unwrap(), c, cls_options(o))?),
            "PACLS" => Model::Pacls(Pacls::fit(x, c, pacls_options(o))?),
            _ => Model::Mcr(Mcr::fit(x.unwrap(), mcr_options(o, 1.0))?),
        })
    }

    fn predict(&self, x: &Mat, augmentation: Option<&Mat>) -> Result<Out, Error> {
        Ok(match self {
            Model::Cls(m) => {
                let d = m.diagnostics(x)?;
                Out {
                    selected: d.selected.iter().map(|b| *b as u8 as f64).collect(),
                    concentrations: d.concentrations,
                    reconstruction: d.reconstruction,
                    residuals: d.residuals,
                    q: d.q_residuals,
                    scale: d.scale,
                }
            }
            Model::Pacls(m) => {
                let d = m.diagnostics(x, augmentation)?;
                Out {
                    concentrations: d.concentrations,
                    reconstruction: d.reconstruction,
                    residuals: d.residuals,
                    q: d.q_residuals,
                    scale: vec![],
                    selected: vec![],
                }
            }
            Model::Mcr(m) => {
                let d = m.diagnostics(x)?;
                Out {
                    concentrations: d.concentrations,
                    reconstruction: d.reconstruction,
                    residuals: d.residuals,
                    q: d.q_residuals,
                    scale: vec![],
                    selected: vec![],
                }
            }
        })
    }

    fn spectra(&self) -> &Mat {
        match self {
            Model::Cls(m) => &m.spectra,
            Model::Pacls(m) => &m.spectra,
            Model::Mcr(m) => &m.spectra,
        }
    }
}

fn field(out: &Out, name: &str) -> Vec<f64> {
    match name {
        "concentrations" => out.concentrations.data.clone(),
        "reconstruction" => out.reconstruction.data.clone(),
        "qResiduals" => out.q.clone(),
        "scale" => out.scale.clone(),
        "selected" => out.selected.clone(),
        other => panic!("field {other}"),
    }
}

fn max_diff(a: &[f64], e: &[f64]) -> f64 {
    assert_eq!(a.len(), e.len());
    a.iter()
        .zip(e)
        .fold(0.0f64, |m, (x, y)| m.max((x - y).abs()))
}

fn mul(a: &Mat, b: &Mat) -> Mat {
    let mut out = Mat::zeros(a.rows, b.cols);
    for i in 0..a.rows {
        for l in 0..a.cols {
            for j in 0..b.cols {
                out.data[i * b.cols + j] += a.get(i, l) * b.get(l, j);
            }
        }
    }
    out
}

#[test]
fn patworks_mixture_cases() {
    let fixture = common::load("mixture_patworks.json");
    let table = fixture["matrices"].as_object().unwrap().clone();
    let mut count = 0;
    for raw in fixture["cases"].as_array().unwrap() {
        let c = resolve(raw, &table);
        let name = c["name"].as_str().unwrap();
        let kind = c["model"].as_str().unwrap();
        let o = &c["options"];
        let x = (!c["fit"]["X"].is_null()).then(|| mat(&c["fit"]["X"]));
        let cc = (!c["fit"]["C"].is_null()).then(|| mat(&c["fit"]["C"]));
        let fitted = Model::fit(kind, o, x.as_ref(), cc.as_ref());
        if let Some(id) = c.get("error").and_then(|v| v.as_str()) {
            let error = fitted.err().unwrap_or_else(|| panic!("{name}: no error"));
            assert_eq!(error.id, id, "{name}");
            count += 1;
            continue;
        }
        let model = fitted.unwrap_or_else(|e| panic!("{name}: {e}"));
        if let Some(id) = c.get("warning").and_then(|v| v.as_str()) {
            let Model::Pacls(m) = &model else {
                panic!("{name}: warning of a non-PACLS model")
            };
            assert!(m.warnings.contains(&id), "{name}: warning {id}");
        }
        for k in c["checks"].as_array().unwrap() {
            let what = k["kind"].as_str().unwrap();
            let xk = k.get("X").map(mat);
            let aug = k.get("augmentation").map(mat);
            let out = xk.as_ref().map(|x| model.predict(x, aug.as_ref()));
            let tol = k.get("absTol").and_then(|v| v.as_f64()).unwrap_or(0.0);
            match what {
                "predict" => {
                    let out = out.unwrap().unwrap();
                    let d = max_diff(
                        &field(&out, k["field"].as_str().unwrap()),
                        &flat(&k["expected"]),
                    );
                    assert!(d <= tol, "{name}: {} differs by {d}", k["field"]);
                }
                "fitted" => {
                    let d = max_diff(&model.spectra().data, &flat(&k["expected"]));
                    assert!(d <= tol, "{name}: spectra differ by {d}");
                }
                "fittedRows" => {
                    let Model::Pacls(m) = &model else { panic!() };
                    assert_eq!(
                        m.augmentation_spectra().rows,
                        k["rows"].as_u64().unwrap() as usize,
                        "{name}"
                    );
                }
                "fittedColumns" => {
                    let s = model.spectra();
                    let cols: Vec<usize> = k["columns"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_u64().unwrap() as usize)
                        .collect();
                    let got: Vec<f64> = (0..s.rows)
                        .flat_map(|i| cols.iter().map(move |&j| s.get(i, j)))
                        .collect();
                    assert!(max_diff(&got, &flat(&k["expected"])) <= tol, "{name}");
                }
                "minFitted" => {
                    let min = model
                        .spectra()
                        .data
                        .iter()
                        .cloned()
                        .fold(f64::INFINITY, f64::min);
                    assert!(min >= k["atLeast"].as_f64().unwrap(), "{name}: min {min}");
                }
                "minPredict" => {
                    let out = out.unwrap().unwrap();
                    let m = &out.concentrations;
                    let values: Vec<f64> = match k.get("columns") {
                        Some(cols) => {
                            let cols: Vec<usize> = cols
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|v| v.as_u64().unwrap() as usize)
                                .collect();
                            (0..m.rows)
                                .flat_map(|i| cols.iter().map(move |&j| m.get(i, j)))
                                .collect()
                        }
                        None => m.data.clone(),
                    };
                    let min = values.iter().cloned().fold(f64::INFINITY, f64::min);
                    assert!(min >= k["atLeast"].as_f64().unwrap(), "{name}: min {min}");
                }
                "maxPredict" => {
                    let out = out.unwrap().unwrap();
                    let max = field(&out, k["field"].as_str().unwrap())
                        .iter()
                        .cloned()
                        .fold(f64::NEG_INFINITY, f64::max);
                    assert!(max < k["below"].as_f64().unwrap(), "{name}: max {max}");
                }
                "rowSums" => {
                    let out = out.unwrap().unwrap();
                    let m = &out.concentrations;
                    for i in 0..m.rows {
                        let s: f64 = m.row(i).iter().sum();
                        assert!(
                            (s - k["expected"].as_f64().unwrap()).abs() <= tol,
                            "{name}: row sum {s}"
                        );
                    }
                }
                "kkt" => {
                    let out = out.unwrap().unwrap();
                    let (c_hat, s, x) = (&out.concentrations, mat(&k["S"]), xk.as_ref().unwrap());
                    let fit = mul(c_hat, &s);
                    let mut r = fit.clone();
                    r.data.iter_mut().zip(&x.data).for_each(|(v, xv)| *v -= xv);
                    let st = Mat::new(
                        s.cols,
                        s.rows,
                        (0..s.cols)
                            .flat_map(|j| (0..s.rows).map(move |i| (i, j)))
                            .map(|(i, j)| s.get(i, j))
                            .collect(),
                    )
                    .unwrap();
                    let g = mul(&r, &st);
                    let ktol = k["tol"].as_f64().unwrap();
                    let min_tol = k["minTol"].as_f64().unwrap();
                    for (cv, gv) in c_hat.data.iter().zip(&g.data) {
                        assert!(
                            *cv >= -min_tol && *gv >= -ktol && (cv * gv).abs() < ktol,
                            "{name}: KKT {cv} {gv}"
                        );
                    }
                }
                "objective" => {
                    let out = out.unwrap().unwrap();
                    let (s, x) = (mat(&k["S"]), xk.as_ref().unwrap());
                    let fit = mul(&out.concentrations, &s);
                    let sse: Vec<f64> = (0..x.rows)
                        .map(|i| {
                            (0..x.cols)
                                .map(|j| (fit.get(i, j) - x.get(i, j)).powi(2))
                                .sum()
                        })
                        .collect();
                    let d = max_diff(&sse, &flat(&k["expected"]));
                    assert!(d <= tol, "{name}: objective differs by {d}");
                }
                "rms" => {
                    let out = out.unwrap().unwrap();
                    let t = flat(&k["truth"]);
                    let a = &out.concentrations.data;
                    let rms = (a.iter().zip(&t).map(|(x, y)| (x - y).powi(2)).sum::<f64>()
                        / a.len() as f64)
                        .sqrt();
                    let max_abs = a
                        .iter()
                        .zip(&t)
                        .fold(0.0f64, |m, (x, y)| m.max((x - y).abs()));
                    if let Some(b) = k.get("below") {
                        assert!(rms < b.as_f64().unwrap(), "{name}: rms {rms}");
                    }
                    if let Some(b) = k.get("above") {
                        assert!(rms > b.as_f64().unwrap(), "{name}: rms {rms}");
                    }
                    if let Some(b) = k.get("maxAbove") {
                        assert!(max_abs > b.as_f64().unwrap(), "{name}: max {max_abs}");
                    }
                }
                "predictShape" => {
                    let Model::Pacls(m) = &model else { panic!() };
                    let d = m.diagnostics(xk.as_ref().unwrap(), None).unwrap();
                    let shape = k["shape"].as_array().unwrap();
                    assert_eq!(
                        d.augmentation_scores.rows,
                        shape[0].as_u64().unwrap() as usize,
                        "{name}"
                    );
                    assert_eq!(
                        d.augmentation_scores.cols,
                        shape[1].as_u64().unwrap() as usize,
                        "{name}"
                    );
                }
                "identity" => {
                    let out = out.unwrap().unwrap();
                    let x = xk.as_ref().unwrap();
                    let sum: Vec<f64> = out
                        .reconstruction
                        .data
                        .iter()
                        .zip(&out.residuals.data)
                        .map(|(a, b)| a + b)
                        .collect();
                    assert!(
                        max_diff(&sum, &x.data) <= tol,
                        "{name}: reconstruction + residuals"
                    );
                    let q: Vec<f64> = (0..x.rows)
                        .map(|i| out.residuals.row(i).iter().map(|v| v * v).sum())
                        .collect();
                    assert!(max_diff(&q, &out.q) <= tol, "{name}: Q");
                }
                "conditionRatio" => {
                    let ratio = match &model {
                        Model::Cls(m) => m.condition_ratio,
                        Model::Pacls(m) => m.condition_ratio,
                        Model::Mcr(_) => panic!(),
                    };
                    if let Some(v) = k.get("atMost") {
                        assert!(ratio < v.as_f64().unwrap(), "{name}: ratio {ratio}");
                    }
                    if let Some(v) = k.get("atLeast") {
                        assert!(ratio > v.as_f64().unwrap(), "{name}: ratio {ratio}");
                    }
                }
                "historyNonincreasing" => {
                    let Model::Mcr(m) = &model else { panic!() };
                    for w in m.objective_history.windows(2) {
                        assert!(
                            w[1] - w[0] <= k["tol"].as_f64().unwrap(),
                            "{name}: objective rose"
                        );
                    }
                }
                "deterministic" => {
                    let again = Model::fit(kind, o, x.as_ref(), cc.as_ref()).unwrap();
                    assert_eq!(again.spectra().data, model.spectra().data, "{name}");
                }
                "unitInvariance" => {
                    let f = k["factor"].as_f64().unwrap();
                    let Model::Mcr(base) = &model else { panic!() };
                    let mut xs = x.clone().unwrap();
                    xs.data.iter_mut().for_each(|v| *v *= f);
                    let small = Mcr::fit(&xs, mcr_options(o, f)).unwrap();
                    assert!(
                        small.num_iterations >= k["minIterations"].as_u64().unwrap() as usize,
                        "{name}"
                    );
                    let scaled: Vec<f64> = small.spectra.data.iter().map(|v| v / f).collect();
                    assert!(
                        max_diff(&scaled, &base.spectra.data) <= tol,
                        "{name}: spectra"
                    );
                    let mut xp = xk.clone().unwrap();
                    let p0 = base.diagnostics(&xp).unwrap().concentrations;
                    xp.data.iter_mut().for_each(|v| *v *= f);
                    let p1 = small.diagnostics(&xp).unwrap().concentrations;
                    assert!(max_diff(&p1.data, &p0.data) <= tol, "{name}: predictions");
                }
                "folds" => {
                    let (xa, ca) = (x.as_ref().unwrap(), cc.as_ref().unwrap());
                    for fold in k["folds"].as_array().unwrap() {
                        let train: Vec<usize> = fold["train"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|v| v.as_u64().unwrap() as usize)
                            .collect();
                        let m = Model::fit(
                            kind,
                            o,
                            Some(&xa.select_rows(&train)),
                            Some(&ca.select_rows(&train)),
                        )
                        .unwrap();
                        let ftol = fold["absTol"].as_f64().unwrap();
                        assert!(
                            max_diff(&m.spectra().data, &flat(&fold["spectra"])) <= ftol,
                            "{name}: fold spectra"
                        );
                        if let Some(test) = fold.get("test") {
                            let test: Vec<usize> = test
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|v| v.as_u64().unwrap() as usize)
                                .collect();
                            let p = m.predict(&xa.select_rows(&test), None).unwrap();
                            assert!(
                                max_diff(&p.concentrations.data, &flat(&fold["predictions"]))
                                    <= ftol,
                                "{name}: fold predictions"
                            );
                        }
                    }
                }
                "predictError" => {
                    let error = out
                        .unwrap()
                        .err()
                        .unwrap_or_else(|| panic!("{name}: no error"));
                    assert_eq!(error.id, k["error"].as_str().unwrap(), "{name}");
                }
                "shapeCosine" => {
                    let Model::Pacls(m) = &model else { panic!() };
                    let q = flat(&k["shape"]);
                    let r = m.residual_shapes.row(0);
                    let dot: f64 = r.iter().zip(&q).map(|(a, b)| a * b).sum();
                    let norm = |v: &[f64]| v.iter().map(|a| a * a).sum::<f64>().sqrt();
                    assert!(
                        dot.abs() / norm(&q) / norm(r) > k["atLeast"].as_f64().unwrap(),
                        "{name}"
                    );
                }
                "orthogonal" => {
                    let Model::Pacls(m) = &model else { panic!() };
                    let s = mat(&k["S"]);
                    let mut total = 0.0;
                    for i in 0..m.residual_shapes.rows {
                        for l in 0..s.rows {
                            let d: f64 = m
                                .residual_shapes
                                .row(i)
                                .iter()
                                .zip(s.row(l))
                                .map(|(a, b)| a * b)
                                .sum();
                            total += d * d;
                        }
                    }
                    assert!(total.sqrt() < k["atMost"].as_f64().unwrap(), "{name}");
                }
                "pipeline" => {} // JavaScript (tools/check_mixture.mjs)
                other => panic!("{name}: unknown check {other}"),
            }
        }
        count += 1;
    }
    assert!(count >= 80, "{count} cases");
}

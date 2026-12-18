//! CLS, PACLS and MCR-ALS against the independent NumPy/SciPy reference
//! `mixture_reference.json` (tools/make_mixture_reference.py: scipy's nnls
//! and bvls, support enumeration for closure, pinv, F-test stepwise
//! selection, MCR-ALS from the same start with PATworks' stopping rules).
//! Tolerances: 1e-11 absolute for CLS and PACLS on unit-scale data (observed
//! about 1e-14), 1e-9 relative for MCR spectra, concentrations and every
//! objective of the history (observed about 2e-14), and the same iteration
//! counts, termination reasons and selected starts.

mod common;

use common::flat;
use patworks_core::mixture::{Cls, ClsAlgorithm, ClsOptions, Mcr, McrOptions, Pacls, PaclsOptions};
use patworks_core::Mat;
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

fn bools(v: &Value) -> Vec<bool> {
    match v {
        Value::Bool(b) => vec![*b],
        Value::Array(a) => a.iter().map(|b| b.as_bool().unwrap()).collect(),
        _ => panic!("booleans"),
    }
}

fn max_diff(a: &[f64], e: &[f64]) -> f64 {
    assert_eq!(a.len(), e.len());
    a.iter()
        .zip(e)
        .fold(0.0f64, |m, (x, y)| m.max((x - y).abs()))
}

fn rel_diff(a: &[f64], e: &[f64]) -> f64 {
    max_diff(a, e) / e.iter().fold(1e-300f64, |m, v| m.max(v.abs()))
}

/// Projector onto the row space of `q` (rows orthonormalised).
fn projector(q: &Mat) -> Vec<f64> {
    let mut basis: Vec<Vec<f64>> = vec![];
    for i in 0..q.rows {
        let mut v = q.row(i).to_vec();
        for b in &basis {
            let d: f64 = v.iter().zip(b).map(|(x, y)| x * y).sum();
            v.iter_mut().zip(b).for_each(|(x, y)| *x -= d * y);
        }
        let n = v.iter().map(|x| x * x).sum::<f64>().sqrt();
        basis.push(v.iter().map(|x| x / n).collect());
    }
    let p = q.cols;
    let mut out = vec![0.0; p * p];
    for b in &basis {
        for i in 0..p {
            for j in 0..p {
                out[i * p + j] += b[i] * b[j];
            }
        }
    }
    out
}

#[test]
fn mixture_matches_numpy_reference() {
    let raw = common::load("mixture_reference.json");
    let table = raw["matrices"].as_object().unwrap().clone();
    let r = resolve(&raw, &table);
    let data = &r["data"];
    let get = |key: &Value| mat(&data[key.as_str().unwrap()]);

    for c in r["cls"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let options = ClsOptions {
            algorithm: ClsAlgorithm::parse(o["algorithm"].as_str().unwrap()).unwrap(),
            pure_spectra: o.get("pureSpectra").map(mat),
            nonnegative_components: o.get("nonnegativeComponents").map(bools),
            estimate_scale: o
                .get("estimateScale")
                .map_or(false, |v| v.as_bool().unwrap()),
            ..ClsOptions::default()
        };
        let x = c
            .get("fitXMatrix")
            .map(mat)
            .unwrap_or_else(|| get(&c["fitX"]));
        let cc = c
            .get("fitCMatrix")
            .map(mat)
            .or_else(|| c.get("fitC").map(get));
        let model = Cls::fit(&x, cc.as_ref(), options).unwrap();
        let out = model.diagnostics(&get(&c["predictX"])).unwrap();
        let mut d = max_diff(&out.concentrations.data, &flat(&c["concentrations"]));
        if let Some(s) = c.get("spectra") {
            d = d.max(max_diff(&model.spectra.data, &flat(s)));
        }
        if let Some(s) = c.get("scale") {
            d = d.max(max_diff(&out.scale, &flat(s)));
        }
        if let Some(s) = c.get("reconstruction") {
            d = d.max(max_diff(&out.reconstruction.data, &flat(s)));
        }
        assert!(d <= 1e-11, "CLS {name}: {d}");
    }

    for c in r["pacls"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let options = PaclsOptions {
            pure_spectra: o.get("pureSpectra").map(mat),
            augmentation: o.get("augmentation").map(mat),
            num_augmentation_components: o
                .get("numAugmentationComponents")
                .map(|v| v.as_u64().unwrap() as usize),
            num_residual_components: o
                .get("numResidualComponents")
                .map_or(0, |v| v.as_u64().unwrap() as usize),
            ..PaclsOptions::default()
        };
        let x = c.get("fitX").map(get);
        let cc = c.get("fitC").map(get);
        let model = Pacls::fit(x.as_ref(), cc.as_ref(), options).unwrap();
        let extra = c.get("predictAugmentation").map(mat);
        let out = model
            .diagnostics(&get(&c["predictX"]), extra.as_ref())
            .unwrap();
        let mut d = max_diff(&out.concentrations.data, &flat(&c["concentrations"])).max(max_diff(
            &out.reconstruction.data,
            &flat(&c["reconstruction"]),
        ));
        if let Some(s) = c.get("spectra") {
            d = d.max(max_diff(&model.spectra.data, &flat(s)));
        }
        if let Some(q) = c.get("residualShapes") {
            d = d.max(max_diff(
                &projector(&model.residual_shapes),
                &projector(&mat(q)),
            ));
        }
        assert!(d <= 1e-11, "PACLS {name}: {d}");
    }

    for c in r["mcr"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let o = &c["options"];
        let x = c.get("XMatrix").map(mat).unwrap_or_else(|| get(&c["X"]));
        let options = McrOptions {
            num_components: o["numComponents"].as_u64().unwrap() as usize,
            initial_spectra: o.get("initialSpectra").map(mat),
            known_spectra: o.get("knownSpectra").map(mat),
            concentration_nonnegative: o.get("concentrationNonnegative").map_or(vec![true], bools),
            spectrum_nonnegative: o.get("spectrumNonnegative").map_or(vec![true], bools),
            closure: o.get("closure").map_or(false, |v| v.as_bool().unwrap()),
            max_iterations: o
                .get("maxIterations")
                .map_or(200, |v| v.as_u64().unwrap() as usize),
            seed: o.get("seed").map_or(0, |v| v.as_u64().unwrap() as u32),
            num_starts: o
                .get("numStarts")
                .map_or(1, |v| v.as_u64().unwrap() as usize),
            ..McrOptions::default()
        };
        let m = Mcr::fit(&x, options).unwrap();
        assert_eq!(
            m.num_iterations,
            c["numIterations"].as_u64().unwrap() as usize,
            "MCR {name}: iterations"
        );
        assert_eq!(
            m.termination_reason,
            c["terminationReason"].as_str().unwrap(),
            "MCR {name}"
        );
        assert_eq!(
            m.selected_start,
            c["selectedStart"].as_u64().unwrap() as usize,
            "MCR {name}"
        );
        let d = rel_diff(&m.spectra.data, &flat(&c["spectra"]))
            .max(rel_diff(
                &m.calibration_concentrations.data,
                &flat(&c["concentrations"]),
            ))
            .max(rel_diff(&m.start_objectives, &flat(&c["startObjectives"])));
        let history = flat(&c["objectiveHistory"]);
        assert_eq!(
            m.objective_history.len(),
            history.len(),
            "MCR {name}: history length"
        );
        let dh = m
            .objective_history
            .iter()
            .zip(&history)
            .fold(0.0f64, |w, (a, e)| w.max((a - e).abs() / e.abs()));
        assert!(d.max(dh) <= 1e-9, "MCR {name}: {d} {dh}");
    }
}

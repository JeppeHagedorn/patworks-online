//! CLS, PACLS and MCR-ALS against the independent NumPy/SciPy reference
//! `mixture_reference.json` (tools/make_mixture_reference.py: scipy's nnls
//! and bvls, support enumeration for closure, pinv, F-test stepwise
//! selection, MCR-ALS from the same start with PATworks' stopping rules).
//! Tolerances: 1e-11 absolute for CLS, PACLS and predictionMetrics on
//! unit-scale data (observed about 1e-13), 1e-9 relative for MCR spectra,
//! concentrations, both objective histories and the start objectives
//! (observed about 1e-12), and the same iteration counts, termination
//! reasons, convergence flags and selected starts. Runs that end on a rising
//! objective check MCR.m's rule with the tolerance at twice and half the rise.

mod common;

use common::flat;
use patworks_core::mixture::{
    prediction_metrics, Cls, ClsAlgorithm, ClsOptions, Mcr, McrOptions, Pacls, PaclsOptions,
};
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
        let px = c
            .get("predictXMatrix")
            .map(mat)
            .unwrap_or_else(|| get(&c["predictX"]));
        let out = model.diagnostics(&px).unwrap();
        let mut d = max_diff(&out.concentrations.data, &flat(&c["concentrations"]));
        if let Some(expected) = c.get("metrics") {
            // predictionMetrics.m from its definitions (values of order one).
            let truth = get(&c["metricsTruth"]);
            let m = prediction_metrics(&truth, &out.concentrations).unwrap();
            for (key, got) in [
                ("RMSE", &m.rmse),
                ("MAE", &m.mae),
                ("Bias", &m.bias),
                ("SEP", &m.sep),
                ("Syx", &m.syx),
                ("R2", &m.r2),
                ("Slope", &m.slope),
                ("Intercept", &m.intercept),
            ] {
                d = d.max(max_diff(got, &flat(&expected[key])));
            }
            assert_eq!(
                m.num_samples as u64,
                expected["NumSamples"].as_u64().unwrap()
            );
        }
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
        let m = Mcr::fit(&x, mcr_options(o)).unwrap();
        assert_eq!(
            m.converged,
            c["converged"].as_bool().unwrap(),
            "MCR {name}: converged"
        );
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
            .max(rel_diff(&m.start_objectives, &flat(&c["startObjectives"])))
            .max(rel_diff(
                &m.normalized_start_objectives,
                &flat(&c["normalizedStartObjectives"]),
            ));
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
        let normalized = flat(&c["normalizedObjectiveHistory"]);
        assert_eq!(
            m.normalized_objective_history.len(),
            normalized.len(),
            "MCR {name}"
        );
        let dn = m
            .normalized_objective_history
            .iter()
            .zip(&normalized)
            .fold(0.0f64, |w, (a, e)| w.max((a - e).abs() / e.abs()));
        assert!(d.max(dh).max(dn) <= 1e-9, "MCR {name}: {d} {dh} {dn}");
    }

    // Runs ending on MCR.m's rejection rule at the round-off floor (see
    // make_mixture_reference.py): the rise rho that ended the run is within
    // a Tolerance of 2 rho (converged) and beyond rho / 2 (rejected), at the
    // same iteration. Whether a seed ends on a rise depends on round-off, so a
    // seed that no longer does (or whose earlier steps stop at the new
    // tolerance) is reported and skipped; the unit tests of rejected_step are
    // the real pin of the rule.
    let reseed = "pick another seed in rounding_floor_cases of tools/make_mixture_reference.py";
    let mut usable = 0;
    for c in r["roundingFloor"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let x = mat(&c["XMatrix"]);
        let options = mcr_options(&c["options"]);
        let first = Mcr::fit(&x, options.clone()).unwrap();
        let current = *first.normalized_objective_history.last().unwrap();
        let rho = first
            .rejected_objective
            .map_or(f64::NAN, |r| (r - current) / current.max(f64::EPSILON));
        if !(rho > 0.0) {
            eprintln!("note {name}: no longer ends on a rise (round-off changed): {reseed}");
            continue;
        }
        let at = |tolerance: f64| {
            Mcr::fit(
                &x,
                McrOptions {
                    tolerance,
                    ..options.clone()
                },
            )
            .unwrap()
        };
        let (hi, lo) = (at(2.0 * rho), at(rho / 2.0));
        if hi.num_iterations != first.num_iterations || lo.num_iterations != first.num_iterations {
            eprintln!("note {name}: at the new tolerance an earlier step already stops: {reseed}");
            continue;
        }
        usable += 1;
        assert_eq!(hi.termination_reason, "numerical-stationarity", "{name}");
        assert!(hi.converged, "{name}");
        assert_eq!(
            lo.termination_reason, "nondecreasing-step-rejected",
            "{name}"
        );
        assert!(!lo.converged, "{name}");
        assert_eq!(hi.rejected_objective, first.rejected_objective, "{name}");
    }
    assert!(
        usable > 0,
        "no round-off-floor seed ends on a rise any more: {reseed}"
    );
}

/// MCR options of a fixture case; what it leaves out takes McrOptions' defaults.
fn mcr_options(o: &Value) -> McrOptions {
    let d = McrOptions::default();
    McrOptions {
        num_components: o["numComponents"].as_u64().unwrap() as usize,
        initial_spectra: o.get("initialSpectra").map(mat),
        known_spectra: o.get("knownSpectra").map(mat),
        concentration_nonnegative: o
            .get("concentrationNonnegative")
            .map_or(d.concentration_nonnegative.clone(), bools),
        spectrum_nonnegative: o
            .get("spectrumNonnegative")
            .map_or(d.spectrum_nonnegative.clone(), bools),
        closure: o.get("closure").map_or(d.closure, |v| v.as_bool().unwrap()),
        closure_total: o
            .get("closureTotal")
            .map_or(d.closure_total, |v| v.as_f64().unwrap()),
        max_iterations: o
            .get("maxIterations")
            .map_or(d.max_iterations, |v| v.as_u64().unwrap() as usize),
        tolerance: o
            .get("tolerance")
            .map_or(d.tolerance, |v| v.as_f64().unwrap()),
        seed: o.get("seed").map_or(d.seed, |v| v.as_u64().unwrap() as u32),
        num_starts: o
            .get("numStarts")
            .map_or(d.num_starts, |v| v.as_u64().unwrap() as usize),
        ..d
    }
}

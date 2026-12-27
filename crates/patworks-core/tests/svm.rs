//! The support vector machines against
//!
//! - what PATworks' own tests state for data given by formula
//!   (`svm_patworks.json`, tools/extract_svm_fixtures.py), with their
//!   tolerances;
//! - libsvm (`svm_reference.json`, tools/make_svm_reference.py): the optimum of
//!   the dual problem and the decision function, on beer and on drawn data;
//! - cases worked out by hand in the comments;
//! - the optimality conditions of every solution, which hold at the optimum
//!   and nowhere else, as the dual problems are convex.
//!
//! At a tolerance of 1e-10 the objective is held to 1e-12 of its size and
//! the decision values to 1e-8. Observed: below 1e-15 and below 1e-9.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::regressors::kernel::{kernel_matrix_svm, KernelKind, KernelSpec};
use patworks_core::svm::one_class::{OneClass, OneClassOptions};
use patworks_core::svm::platt::{self, PlattSettings};
use patworks_core::svm::smo::{self, Formulation, Problem, SmoSettings, Solution};
use patworks_core::svm::svr::{Svr, SvrOptions, Tube};
use patworks_core::svm::MachineOptions;
use patworks_core::Mat;
use serde_json::Value;

const OBJECTIVE: f64 = 1e-12;
const DECISION: f64 = 1e-8;

fn spec(value: &Value) -> KernelSpec {
    KernelSpec {
        kind: KernelKind::parse(value["kernel"].as_str().unwrap(), true).unwrap(),
        scale: value["scale"].as_f64().unwrap_or(1.0),
        degree: value["degree"].as_i64().unwrap_or(3) as i32,
        offset: value["coef0"].as_f64().unwrap_or(1.0),
    }
}

fn smo_settings(kernel: KernelSpec, tolerance: f64) -> SmoSettings {
    SmoSettings {
        kernel,
        tolerance,
        max_iterations: 100_000,
        cache_size_mb: 128.0,
        formulation: Formulation::Standard,
    }
}

fn platt_settings(kernel: KernelSpec, tolerance: f64) -> PlattSettings {
    PlattSettings {
        kernel,
        tolerance,
        max_iterations: 100_000,
        cache_size_mb: 128.0,
    }
}

/// `sum(y a k(x, x(i)))` of every row.
fn expansion(x: &Mat, y: &[f64], alpha: &[f64], kernel: &KernelSpec) -> Vec<f64> {
    let k = kernel_matrix_svm(x, x, kernel);
    (0..x.rows)
        .map(|i| (0..x.rows).map(|j| k.get(i, j) * y[j] * alpha[j]).sum())
        .collect()
}

/// C-SVC: every row at 0 has a margin of at least 1, every row at its bound of
/// at most 1, every row between of 1; and `y' a` is 0. Within rounding of its
/// bound is at it (Platt's solver steps to 8 spacings from there at most).
fn worst_margin(y: &[f64], alpha: &[f64], bound: &[f64], decision: &[f64]) -> f64 {
    let balance: f64 = y.iter().zip(alpha).map(|(y, a)| y * a).sum();
    let mut worst = balance.abs();
    for i in 0..y.len() {
        assert!(alpha[i] >= 0.0 && alpha[i] <= bound[i], "outside the box");
        let margin = y[i] * decision[i];
        if alpha[i] < bound[i] * (1.0 - 1e-14) {
            worst = worst.max(1.0 - margin);
        }
        if alpha[i] > 0.0 {
            worst = worst.max(margin - 1.0);
        }
    }
    worst
}

fn solve_standard(x: &Mat, y: &[f64], bound: &[f64], settings: &SmoSettings) -> Solution {
    let n = x.rows;
    let index: Vec<usize> = (0..n).collect();
    let problem = Problem {
        x,
        index: &index,
        y,
        p: &vec![-1.0; n],
        bound,
    };
    smo::solve(&problem, &vec![0.0; n], settings)
}

#[test]
fn solver_cases_of_patworks_tests() {
    let fixture = load("svm_patworks.json");
    for case in fixture["solver"].as_array().unwrap() {
        let (x, y, bound) = (matrix(&case["X"]), flat(&case["y"]), flat(&case["bound"]));
        let index: Vec<usize> = (0..x.rows).collect();
        let problem = Problem {
            x: &x,
            index: &index,
            y: &y,
            p: &flat(&case["p"]),
            bound: &bound,
        };
        let settings = SmoSettings {
            max_iterations: 1000,
            cache_size_mb: 1.0,
            ..smo_settings(spec(case), case["tolerance"].as_f64().unwrap())
        };
        let expect = &case["expect"];
        let tol = expect["tol"].as_f64().unwrap();
        let solution = smo::solve(&problem, &vec![0.0; x.rows], &settings);
        assert!(solution.converged);
        assert_close("alpha", &solution.alpha, &flat(&expect["alpha"]), tol, 0.0);
        assert!((solution.rho - expect["rho"].as_f64().unwrap()).abs() <= tol);
        let weight: f64 = (0..x.rows)
            .map(|i| x.get(i, 0) * y[i] * solution.alpha[i])
            .sum();
        assert!((weight - expect["weight"].as_f64().unwrap()).abs() <= tol);
        // Platt's solver has the same optimum: f(x) = x.
        let machine = platt::fit(&x, &y, &bound, &platt_settings(spec(case), 1e-10)).unwrap();
        assert_close(
            "Platt alpha",
            &machine.alpha,
            &flat(&expect["alpha"]),
            tol,
            0.0,
        );
        assert!(machine.bias.abs() <= tol);
    }
}

#[test]
fn kernels_follow_their_formulas() {
    let fixture = load("svm_patworks.json");
    for case in fixture["kernels"].as_array().unwrap() {
        let k = kernel_matrix_svm(&matrix(&case["A"]), &matrix(&case["B"]), &spec(case));
        let name = case["kernel"].as_str().unwrap();
        assert_close(
            name,
            &k.data,
            &flat(&case["K"]),
            case["tol"].as_f64().unwrap(),
            0.0,
        );
    }
}

#[test]
fn two_classes_against_libsvm() {
    let clouds = &load("svm_reference.json")["clouds"];
    let (x, y) = (matrix(&clouds["X"]), flat(&clouds["y"]));
    for case in clouds["cost"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let (kernel, bound) = (spec(&case["kernel"]), flat(&case["bound"]));
        let (optimum, decision) = (case["objective"].as_f64().unwrap(), flat(&case["decision"]));

        let wss2 = solve_standard(&x, &y, &bound, &smo_settings(kernel, 1e-10));
        assert!(wss2.converged && wss2.maximal_violation < 1e-10, "{name}");
        assert_eq!(wss2.stop_reason, "optimality-tolerance");
        let values: Vec<f64> = expansion(&x, &y, &wss2.alpha, &kernel)
            .iter()
            .map(|v| v - wss2.rho)
            .collect();
        assert!((wss2.objective / optimum - 1.0).abs() < OBJECTIVE, "{name}");
        assert_close(name, &values, &decision, DECISION, 0.0);
        assert!(worst_margin(&y, &wss2.alpha, &bound, &values) < 1e-9);

        let machine = platt::fit(&x, &y, &bound, &platt_settings(kernel, 1e-10)).unwrap();
        assert!(machine.converged && machine.kkt_residual <= 1e-10, "{name}");
        let values: Vec<f64> = expansion(&x, &y, &machine.alpha, &kernel)
            .iter()
            .map(|v| v + machine.bias)
            .collect();
        assert!((machine.dual_objective / -optimum - 1.0).abs() < OBJECTIVE);
        assert_close(name, &values, &decision, DECISION, 0.0);
        assert!(worst_margin(&y, &machine.alpha, &bound, &values) < 1e-9);
        // The primal problem has the same optimum (its value is not flat there:
        // it changes with the violation itself, not with its square).
        assert!((machine.primal_objective / -optimum - 1.0).abs() < 1e-8);
        assert!(machine.duality_gap < 1e-8 && machine.equality_residual < 1e-9);

        // The default tolerance: the objective is flat at the optimum.
        for objective in [
            solve_standard(&x, &y, &bound, &smo_settings(kernel, 1e-3)).objective,
            -platt::fit(&x, &y, &bound, &platt_settings(kernel, 1e-3))
                .unwrap()
                .dual_objective,
        ] {
            assert!(objective >= optimum - 1e-9 * optimum.abs());
            assert!((objective / optimum - 1.0).abs() < 1e-3, "{name}");
        }
    }
}

/// nu-SVC: the sums of the two classes are fixed, and the function is divided
/// by the margin R. At nu = 0.4 one class has no multiplier inside its box, so
/// its offset is half way between the bounds the others give.
#[test]
fn sums_per_class_against_libsvm() {
    let clouds = &load("svm_reference.json")["clouds"];
    let (x, y) = (matrix(&clouds["X"]), flat(&clouds["y"]));
    let n = x.rows;
    let index: Vec<usize> = (0..n).collect();
    for case in clouds["nu"].as_array().unwrap() {
        let (nu, kernel) = (case["nu"].as_f64().unwrap(), spec(&case["kernel"]));
        let half = nu * n as f64 / 2.0;
        let mut left = [half; 2];
        let start: Vec<f64> = y
            .iter()
            .map(|label| {
                let of = &mut left[usize::from(*label < 0.0)];
                let a = of.min(1.0);
                *of -= a;
                a
            })
            .collect();
        let problem = Problem {
            x: &x,
            index: &index,
            y: &y,
            p: &vec![0.0; n],
            bound: &vec![1.0; n],
        };
        let settings = SmoSettings {
            formulation: Formulation::Nu,
            ..smo_settings(kernel, 1e-10)
        };
        let solution = smo::solve(&problem, &start, &settings);
        assert!(solution.converged);
        let optimum = case["objective"].as_f64().unwrap();
        assert!((solution.objective / optimum - 1.0).abs() < OBJECTIVE);
        for side in [1.0, -1.0] {
            let sum: f64 = (0..n)
                .filter(|&i| y[i] == side)
                .map(|i| solution.alpha[i])
                .sum();
            assert!((sum - half).abs() < 1e-9, "nu {nu}");
        }
        let margin = solution.r.unwrap();
        assert!((margin - case["margin"].as_f64().unwrap()).abs() < DECISION);
        let values: Vec<f64> = expansion(&x, &y, &solution.alpha, &kernel)
            .iter()
            .map(|v| (v - solution.rho) / margin)
            .collect();
        assert_close("nu", &values, &flat(&case["decision"]), DECISION, 0.0);
    }
}

/// Less memory: columns that were used last are kept, and the rest is computed
/// again. PATworks' test asks for the same objective to 1e-5.
#[test]
fn a_small_cache_finds_the_same_optimum() {
    let clouds = &load("svm_reference.json")["clouds"];
    let (x, y) = (matrix(&clouds["X"]), flat(&clouds["y"]));
    let bound = vec![1.0; x.rows];
    let kernel = spec(&clouds["cost"][0]["kernel"]);
    let whole = solve_standard(&x, &y, &bound, &smo_settings(kernel, 1e-6));
    let small = SmoSettings {
        cache_size_mb: 1e-3,
        ..smo_settings(kernel, 1e-6)
    };
    let kept = solve_standard(&x, &y, &bound, &small);
    assert!(whole.converged && kept.converged);
    assert_eq!(whole.kernel_cache_bytes, 8 * 60 * 60);
    // floor(1e-3 * 2^20) = 1048 bytes hold two columns of 60.
    assert_eq!(kept.kernel_cache_bytes, 8 * 60 * 2);
    assert!((kept.objective / whole.objective - 1.0).abs() < 1e-5);

    let of = |cache_size_mb| {
        let settings = PlattSettings {
            cache_size_mb,
            ..platt_settings(kernel, 1e-8)
        };
        platt::fit(&x, &y, &bound, &settings).unwrap()
    };
    let (whole, kept, none) = (of(128.0), of(1e-3), of(1e-4));
    // Platt's solver goes without a cache when not one column fits.
    assert_eq!(kept.kernel_cache_bytes, 8 * 60 * 2);
    assert_eq!(none.kernel_cache_bytes, 0);
    for other in [kept, none] {
        assert!(max_abs_diff(&other.alpha, &whole.alpha) < 1e-6);
    }
}

/// Three rows 0, 1 and 3 of one variable, one class (nu = 1, linear kernel):
/// all multipliers are 1, so nothing can move, and the start is the optimum.
/// Then a limit of one step, which does stop.
#[test]
fn why_a_solver_stopped() {
    let x = Mat::new(3, 1, vec![0.0, 1.0, 3.0]).unwrap();
    let kernel = KernelSpec {
        kind: KernelKind::Linear,
        scale: 1.0,
        degree: 3,
        offset: 1.0,
    };
    let problem = Problem {
        x: &x,
        index: &[0, 1, 2],
        y: &[1.0; 3],
        p: &[0.0; 3],
        bound: &[1.0; 3],
    };
    let stuck = smo::solve(&problem, &[1.0; 3], &smo_settings(kernel, 1e-3));
    assert!(stuck.converged && stuck.iterations == 0 && stuck.maximal_violation == 0.0);
    // No multiplier below its bound: rho is the highest of K * 1 = 0, 4, 12.
    assert_eq!(stuck.rho, 12.0);
    assert_eq!(stuck.alpha, [1.0; 3]);

    let clouds = &load("svm_reference.json")["clouds"];
    let (x, y) = (matrix(&clouds["X"]), flat(&clouds["y"]));
    let one = SmoSettings {
        max_iterations: 1,
        ..smo_settings(kernel, 1e-3)
    };
    let stopped = solve_standard(&x, &y, &[1.0; 60], &one);
    assert!(!stopped.converged);
    assert_eq!(
        (stopped.iterations, stopped.stop_reason),
        (1, "iteration-limit")
    );
    let one = PlattSettings {
        max_iterations: 1,
        ..platt_settings(kernel, 1e-3)
    };
    let stopped = platt::fit(&x, &y, &[1.0; 60], &one).unwrap();
    assert!(!stopped.converged);
    assert_eq!(
        (stopped.iterations, stopped.stop_reason),
        (1, "iteration-limit")
    );
}

/// Numbers beyond the range of a double are refused, not returned.
#[test]
fn a_kernel_beyond_numeric_range() {
    let x = Mat::new(4, 1, vec![-2e200, -1e200, 1e200, 2e200]).unwrap();
    let y = [-1.0, -1.0, 1.0, 1.0];
    let kernel = KernelSpec {
        kind: KernelKind::Linear,
        scale: 1.0,
        degree: 3,
        offset: 1.0,
    };
    let error = platt::fit(&x, &y, &[1.0; 4], &platt_settings(kernel, 1e-3)).unwrap_err();
    assert_eq!(error.id, "patworks:classification:KernelRange");
    // The general solver leaves that to its caller, as PATworks' does.
    let settings = SmoSettings {
        max_iterations: 100,
        ..smo_settings(kernel, 1e-3)
    };
    let solution = solve_standard(&x, &y, &[1.0; 4], &settings);
    assert!(!solution.gradient.iter().all(|v| v.is_finite()) || !solution.converged);
}

/// The options of a case, with the names of the JavaScript API.
fn machine(value: &Value) -> MachineOptions {
    let defaults = MachineOptions::default();
    MachineOptions {
        kernel: value["kernel"]
            .as_str()
            .map_or(defaults.kernel, |k| KernelKind::parse(k, true).unwrap()),
        kernel_scale: value["kernelScale"].as_f64(),
        degree: value["degree"].as_i64().map_or(3, |d| d as i32),
        coef0: value["coef0"].as_f64().unwrap_or(1.0),
        scale: value["scale"].as_bool().unwrap_or(true),
        tolerance: value["tolerance"].as_f64().unwrap_or(1e-10),
        ..defaults
    }
}

fn svr_options(value: &Value) -> SvrOptions {
    SvrOptions {
        tube: match value["type"].as_str() {
            Some("nu") => Tube::Nu(value["nu"].as_f64().unwrap()),
            _ => Tube::Epsilon(value["epsilon"].as_f64().unwrap_or(0.1)),
        },
        box_constraint: value["boxConstraint"].as_f64().unwrap_or(1.0),
        machine: machine(value),
    }
}

/// The multipliers of a model on every calibration row.
fn every(n: usize, support: &[usize], coefficients: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; n];
    for (i, b) in support.iter().zip(coefficients) {
        out[*i] = *b;
    }
    out
}

/// SVR, in standard deviations of the response: no multipliers on both sides
/// of a row, a sum of 0, a row inside the tube only at 0, on its edge between
/// 0 and C, outside only at C.
fn worst_of_the_tube(model: &Svr, x: &Mat, y: &[f64], options: &SvrOptions) -> f64 {
    let c = options.box_constraint;
    let epsilon = model.fitted_epsilon / model.y_scale;
    let fitted = model.predict(x).unwrap();
    let sum: f64 = model.coefficients.iter().sum();
    let mut worst = sum.abs();
    for i in 0..y.len() {
        let (a, s) = (model.alpha[i], model.alpha_star[i]);
        assert!((0.0..=c).contains(&a) && (0.0..=c).contains(&s));
        let r = (y[i] - fitted[i]) / model.y_scale;
        for (a, above) in [(a, r - epsilon), (s, -r - epsilon)] {
            if a < c {
                worst = worst.max(above);
            }
            if a > 0.0 {
                worst = worst.max(-above);
            }
        }
        if epsilon > 1e-6 {
            assert!(a * s <= 1e-12, "row {i}: {a} {s}");
        }
    }
    worst
}

fn check_svr(name: &str, x: &Mat, y: &[f64], new: &Mat, case: &Value) {
    let options = svr_options(&case["options"]);
    let model = Svr::fit(x, y, &options).unwrap();
    let report = &model.convergence;
    assert!(report.converged && report.kkt_residual < 1e-10, "{name}");
    assert!(worst_of_the_tube(&model, x, y, &options) < 1e-9, "{name}");
    let of = |key: &str| case[key].as_f64();
    assert_eq!(
        model.inputs.kernel_scale.is_some(),
        of("kernelScale").is_some()
    );
    if let (Some(s), Some(expected)) = (model.inputs.kernel_scale, of("kernelScale")) {
        assert!((s / expected - 1.0).abs() < 1e-12, "{name}: width");
    }
    let optimum = of("dualObjective").unwrap();
    assert!(
        (report.dual_objective / optimum - 1.0).abs() < OBJECTIVE,
        "{name}"
    );
    let b = every(x.rows, &model.support, &model.coefficients);
    let expected = flat(&case["coefficients"]);
    assert_close(name, &b, &expected, 1e-7, 0.0);
    assert_eq!(report.bounded as f64, of("bounded").unwrap(), "{name}");
    assert_eq!(
        report.support_vectors,
        expected.iter().filter(|b| **b != 0.0).count()
    );
    assert!(
        (model.bias - of("bias").unwrap()).abs() < DECISION,
        "{name}"
    );
    assert!((model.fitted_epsilon - of("fittedEpsilon").unwrap()).abs() < DECISION);
    let fitted = model.predict(x).unwrap();
    assert_close(name, &fitted, &flat(&case["fitted"]), DECISION, 0.0);
    let predicted = model.predict(new).unwrap();
    assert_close(name, &predicted, &flat(&case["predictions"]), DECISION, 0.0);
    if let Some((weight, intercept)) = &model.linear {
        let norm = weight.iter().map(|w| w * w).sum::<f64>().sqrt();
        assert!((norm - of("slopeNorm").unwrap()).abs() < DECISION * norm);
        assert!((intercept - of("intercept").unwrap()).abs() < 1e-7);
        for (i, value) in predicted.iter().enumerate() {
            let line: f64 = new.row(i).iter().zip(weight).map(|(x, w)| x * w).sum();
            assert!((line + intercept - value).abs() < 1e-9);
        }
    } else {
        assert!(of("slopeNorm").is_none());
    }
}

#[test]
fn svr_against_libsvm() {
    let reference = load("svm_reference.json");
    let wave = &reference["wave"];
    let (x, y, new) = (matrix(&wave["X"]), flat(&wave["y"]), matrix(&wave["Xnew"]));
    for (k, case) in wave["cases"].as_array().unwrap().iter().enumerate() {
        check_svr(&format!("wave {k}"), &x, &y, &new, case);
    }
    let beer = load_beer();
    let (x, y, new) = (
        matrix(&beer["calibration"]["X"]),
        flat(&beer["calibration"]["y"]),
        matrix(&beer["test"]["X"]),
    );
    let cases = reference["beer"]["regression"].as_array().unwrap();
    for (k, case) in cases.iter().enumerate() {
        check_svr(&format!("beer {k}"), &x, &y, &new, case);
    }
}

/// Two rows, x = -1 and 1 with y = -1 and 1, linear kernel, not scaled. With
/// the response in its standard deviation sqrt(2), z = -/+ 1/sqrt(2), and the
/// dual is 2 t^2 - 2 t / sqrt(2) + 2 epsilon t for coefficients (-t, t), so
/// t = (1/sqrt(2) - epsilon) / 2: the line passes epsilon inside both rows.
#[test]
fn svr_by_hand() {
    let (x, y) = (Mat::new(2, 1, vec![-1.0, 1.0]).unwrap(), [-1.0, 1.0]);
    let root = 2.0f64.sqrt();
    let fit = |tube, box_constraint| {
        let machine = MachineOptions {
            kernel: KernelKind::Linear,
            scale: false,
            tolerance: 1e-12,
            ..MachineOptions::default()
        };
        let options = SvrOptions {
            tube,
            box_constraint,
            machine,
        };
        Svr::fit(&x, &y, &options).unwrap()
    };
    let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-12, "{a} {b}");
    let t = |epsilon: f64| (1.0 / root - epsilon) / 2.0;

    let model = fit(Tube::Epsilon(0.1), 1.0);
    assert_close("t", &model.coefficients, &[-t(0.1), t(0.1)], 1e-12, 0.0);
    let (slope, intercept) = model.linear.clone().unwrap();
    close(slope[0], 1.0 - 0.1 * root);
    close(intercept, 0.0);
    close(model.fitted_epsilon, 0.1 * root);
    let value = 2.0 * t(0.1) * t(0.1);
    close(model.convergence.dual_objective, value);

    // A penalty below t: both rows at the bound and outside the tube.
    let model = fit(Tube::Epsilon(0.1), 0.2);
    assert_close("C", &model.coefficients, &[-0.2, 0.2], 0.0, 0.0);
    close(model.linear.unwrap().0[0], 0.4 * root);
    assert_eq!(model.convergence.bounded, 2);

    // A tube wider than the response: a flat line, and no support vectors.
    let model = fit(Tube::Epsilon(1.0), 1.0);
    assert!(model.support.is_empty());
    assert_eq!(model.predict(&x).unwrap(), [0.0, 0.0]);

    // nu = 0.2: both sums are C nu n / 2 = 0.2, so t = 0.2 and the tube is
    // what the line leaves: 1/sqrt(2) - 0.4.
    let model = fit(Tube::Nu(0.2), 1.0);
    assert_close("nu", &model.coefficients, &[-0.2, 0.2], 1e-12, 0.0);
    close(model.fitted_epsilon, (1.0 / root - 0.4) * root);
}

/// The nu-property (Schölkopf et al. 2000): at most a share nu of the rows is
/// outside the tube, at least nu are support vectors.
#[test]
fn nu_svr_has_the_nu_property() {
    let wave = &load("svm_reference.json")["wave"];
    let (x, y) = (matrix(&wave["X"]), flat(&wave["y"]));
    let n = y.len() as f64;
    for nu in [0.1, 0.2, 0.35, 0.5, 0.8] {
        let options = SvrOptions {
            tube: Tube::Nu(nu),
            machine: MachineOptions {
                kernel_scale: Some(0.5),
                scale: false,
                tolerance: 1e-6,
                ..MachineOptions::default()
            },
            ..SvrOptions::default()
        };
        let model = Svr::fit(&x, &y, &options).unwrap();
        assert!(model.convergence.converged && model.fitted_epsilon > 0.0);
        let outside = y
            .iter()
            .zip(model.predict(&x).unwrap())
            .filter(|(y, f)| (*y - f).abs() > model.fitted_epsilon * (1.0 + 1e-3))
            .count();
        assert!(outside as f64 / n <= nu, "nu {nu}: {outside} outside");
        assert!(model.support.len() as f64 / n >= nu, "nu {nu}");
    }
}

/// The sigmoid kernel is no inner product, so its dual problem can have several
/// optima and libsvm may end at another one: the conditions of one are checked.
#[test]
fn sigmoid_kernel_ends_where_the_conditions_hold() {
    let wave = &load("svm_reference.json")["wave"];
    let (x, y) = (matrix(&wave["X"]), flat(&wave["y"]));
    for (scale, coef0) in [(None, 1.0), (None, 0.0), (Some(2.0), -0.5)] {
        for tube in [Tube::Epsilon(0.1), Tube::Nu(0.4)] {
            let options = SvrOptions {
                tube,
                box_constraint: 2.0,
                machine: MachineOptions {
                    kernel: KernelKind::Sigmoid,
                    kernel_scale: scale,
                    coef0,
                    tolerance: 1e-9,
                    ..MachineOptions::default()
                },
            };
            let model = Svr::fit(&x, &y, &options).unwrap();
            assert!(model.convergence.converged, "{scale:?} {coef0} {tube:?}");
            assert!(worst_of_the_tube(&model, &x, &y, &options) < 1e-8);
        }
    }
}

#[test]
fn svr_cases_of_patworks_tests() {
    let fixture = load("svm_patworks.json");
    let line = &fixture["line"];
    let (x, y) = (matrix(&line["X"]), flat(&line["y"]));
    let model = Svr::fit(&x, &y, &svr_options(&line["options"])).unwrap();
    let expect = &line["expect"];
    let of = |key: &str| expect[key].as_f64().unwrap();
    let epsilon = model.fitted_epsilon;
    assert!(model.convergence.converged);
    assert!((epsilon / of("fittedEpsilon") - 1.0).abs() <= of("fittedEpsilonRelTol"));
    let fitted = model.predict(&x).unwrap();
    assert!(max_abs_diff(&fitted, &y) <= epsilon + of("residualTol"));
    let (slope, intercept) = model.linear.clone().unwrap();
    assert!((slope[0] - of("slope")).abs() <= 2.0 * epsilon);
    assert!((intercept - of("intercept")).abs() <= 2.0 * epsilon);
    let straight: Vec<f64> = x.data.iter().map(|x| x * slope[0] + intercept).collect();
    assert_close("line", &fitted, &straight, of("linearTol"), 0.0);
    // The flattest line that stays in the tube over [-1, 1]: 2 - epsilon.
    assert!((slope[0] - (of("slope") - epsilon)).abs() < 1e-6);

    let case = &fixture["constantChannels"];
    let (x, y, new) = (matrix(&case["X"]), flat(&case["y"]), matrix(&case["Xnew"]));
    let constant = flat(&case["constant"]);
    let wider = |m: &Mat, move_by: f64| {
        let row = |i: usize| {
            let more = constant.iter().map(|v| v + move_by);
            m.row(i).iter().copied().chain(more).collect::<Vec<f64>>()
        };
        let data: Vec<f64> = (0..m.rows).flat_map(row).collect();
        Mat::new(m.rows, m.cols + constant.len(), data).unwrap()
    };
    let options = svr_options(&case["options"]);
    let alone = Svr::fit(&x, &y, &options).unwrap();
    let model = Svr::fit(&wider(&x, 0.0), &y, &options).unwrap();
    assert!(model.inputs.x_scale[3..].iter().all(|s| *s == 1.0));
    assert_close(
        "constant channels",
        &model
            .predict(&wider(&new, case["moved"].as_f64().unwrap()))
            .unwrap(),
        &alone.predict(&new).unwrap(),
        case["tol"].as_f64().unwrap(),
        0.0,
    );
}

/// The units of the spectra and of the response do not matter, a constant
/// response is predicted as it is, and less memory gives the same model.
#[test]
fn svr_units_and_memory() {
    let wave = &load("svm_reference.json")["wave"];
    let (x, y) = (matrix(&wave["X"]), flat(&wave["y"]));
    let options = SvrOptions {
        machine: MachineOptions {
            tolerance: 1e-10,
            ..MachineOptions::default()
        },
        ..SvrOptions::default()
    };
    let fit = |x: &Mat, y: &[f64], options: &SvrOptions| Svr::fit(x, y, options).unwrap();
    let base = fit(&x, &y, &options).predict(&x).unwrap();
    let mut moved = x.clone();
    moved.data.iter_mut().for_each(|v| *v = 1000.0 * *v + 5.0);
    let scaled: Vec<f64> = y.iter().map(|v| -40.0 * v + 300.0).collect();
    let back: Vec<f64> = fit(&moved, &scaled, &options)
        .predict(&moved)
        .unwrap()
        .iter()
        .map(|v| (v - 300.0) / -40.0)
        .collect();
    assert_close("units", &back, &base, 1e-8, 0.0);

    let small = SvrOptions {
        machine: MachineOptions {
            cache_size_mb: 1e-3,
            ..options.machine.clone()
        },
        ..options.clone()
    };
    let model = fit(&x, &y, &small);
    assert_eq!(model.convergence.kernel_cache_bytes, 8 * 40 * 2);
    assert_close("memory", &model.predict(&x).unwrap(), &base, 1e-8, 0.0);

    let level = fit(&x, &[7.25; 40], &options);
    assert!(level.support.is_empty());
    assert_eq!(level.predict(&x).unwrap(), [7.25; 40]);
}

#[test]
fn svr_refusals() {
    let x = Mat::new(3, 1, vec![0.0, 1.0, 3.0]).unwrap();
    let y = [1.0, 2.0, 2.5];
    let id = |x: &Mat, y: &[f64], change: &dyn Fn(&mut SvrOptions)| {
        let mut options = SvrOptions::default();
        change(&mut options);
        Svr::fit(x, y, &options).unwrap_err().id
    };
    let same = |_: &mut SvrOptions| {};
    let positive = "MATLAB:validators:mustBePositive";
    assert_eq!(id(&x, &y, &|o| o.box_constraint = 0.0), positive);
    assert_eq!(id(&x, &y, &|o| o.tube = Tube::Epsilon(-0.1)), positive);
    assert_eq!(id(&x, &y, &|o| o.tube = Tube::Nu(0.0)), positive);
    assert_eq!(id(&x, &y, &|o| o.tube = Tube::Nu(1.5)), positive);
    assert_eq!(id(&x, &y, &|o| o.machine.tolerance = 0.0), positive);
    assert_eq!(id(&x, &y, &|o| o.machine.degree = 0), positive);
    assert_eq!(
        id(&x, &y, &|o| o.machine.kernel_scale = Some(-1.0)),
        "patworks:regression:KernelScale"
    );
    assert_eq!(
        id(&x.select_rows(&[0]), &y[..1], &same),
        "patworks:regression:TooFewSamples"
    );
    assert_eq!(
        id(&x, &[1.0, f64::NAN, 2.0], &same),
        "MATLAB:validators:mustBeFinite"
    );
    assert_eq!(id(&x, &[], &same), "patworks:regression:ResponseSize");
    let huge = Mat::new(3, 1, vec![1e200, -3e200, 2e200]).unwrap();
    let linear = |o: &mut SvrOptions| {
        o.machine.kernel = KernelKind::Linear;
        o.machine.scale = false;
    };
    assert_eq!(id(&huge, &y, &linear), "patworks:regression:NumericalRange");
    // Fitted on ordinary numbers, asked for a row far beyond them.
    let mut options = SvrOptions::default();
    options.machine.kernel = KernelKind::Polynomial;
    let model = Svr::fit(&x, &y, &options).unwrap();
    let far = Mat::new(1, 1, vec![1e200]).unwrap();
    assert_eq!(
        model.predict(&far).unwrap_err().id,
        "patworks:regression:KernelRange"
    );
    let wide = Mat::new(1, 2, vec![1.0, 2.0]).unwrap();
    assert_eq!(
        model.predict(&wide).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
}

fn one_class_options(value: &Value) -> OneClassOptions {
    OneClassOptions {
        nu: value["nu"].as_f64().unwrap_or(0.05),
        machine: machine(value),
    }
}

/// One class: multipliers in [0, 1] that sum to nu n; a row at 0 inside or on
/// the boundary, one at 1 outside or on it, one between on it.
fn worst_of_the_boundary(model: &OneClass, x: &Mat, nu: f64) -> f64 {
    let alpha = every(x.rows, &model.support, &model.coefficients);
    let decision = model.decision(x).unwrap();
    let mut worst = (alpha.iter().sum::<f64>() - nu * x.rows as f64).abs();
    for (a, f) in alpha.iter().zip(&decision) {
        assert!((0.0..=1.0).contains(a));
        if *a < 1.0 {
            worst = worst.max(-f);
        }
        if *a > 0.0 {
            worst = worst.max(*f);
        }
    }
    worst
}

fn check_one_class(name: &str, x: &Mat, new: &Mat, case: &Value) {
    let options = one_class_options(&case["options"]);
    let model = OneClass::fit(x, &options).unwrap();
    let report = &model.convergence;
    let of = |key: &str| case[key].as_f64().unwrap();
    assert!(report.converged && report.kkt_residual < 1e-10, "{name}");
    assert!(
        worst_of_the_boundary(&model, x, options.nu) < 1e-9,
        "{name}"
    );
    let width = model.inputs.kernel_scale.unwrap() / of("kernelScale");
    assert!((width - 1.0).abs() < 1e-12, "{name}: width");
    let relative = report.dual_objective / of("dualObjective") - 1.0;
    assert!(relative.abs() < OBJECTIVE, "{name}: {relative:e}");
    let alpha = every(x.rows, &model.support, &model.coefficients);
    // The multipliers of nearly equal rows may trade places; what they give may not.
    assert_close(name, &alpha, &flat(&case["coefficients"]), 1e-6, 0.0);
    assert_eq!(report.bounded as f64, of("bounded"), "{name}");
    assert!((model.rho - of("rho")).abs() < DECISION, "{name}");
    let fitted = model.decision(x).unwrap();
    assert_close(name, &fitted, &flat(&case["fitted"]), DECISION, 0.0);
    let decision = model.decision(new).unwrap();
    assert_close(name, &decision, &flat(&case["decision"]), DECISION, 0.0);
}

#[test]
fn one_class_against_libsvm() {
    let reference = load("svm_reference.json");
    let cloud = &reference["cloud"];
    let (x, new) = (matrix(&cloud["X"]), matrix(&cloud["Xnew"]));
    for (k, case) in cloud["cases"].as_array().unwrap().iter().enumerate() {
        check_one_class(&format!("cloud {k}"), &x, &new, case);
    }
    let beer = load_beer();
    let x = matrix(&beer["calibration"]["X"]);
    let new = matrix(&beer["test"]["X"]);
    let cases = reference["beer"]["oneClass"].as_array().unwrap();
    for (k, case) in cases.iter().enumerate() {
        check_one_class(&format!("beer {k}"), &x, &new, case);
    }
}

/// Two rows, x = -1 and 1, the Gaussian kernel of width 1, not scaled: the
/// kernel value between them is k = exp(-2).
#[test]
fn one_class_by_hand() {
    let x = Mat::new(2, 1, vec![-1.0, 1.0]).unwrap();
    let k = (-2.0f64).exp();
    let fit = |nu| {
        let machine = MachineOptions {
            kernel_scale: Some(1.0),
            scale: false,
            tolerance: 1e-12,
            ..MachineOptions::default()
        };
        OneClass::fit(&x, &OneClassOptions { nu, machine }).unwrap()
    };
    // nu = 0.5: the multipliers sum to 1 and share it, as the rows are alike.
    let model = fit(0.5);
    assert_close("half", &model.coefficients, &[0.5, 0.5], 1e-12, 0.0);
    assert!((model.rho - (1.0 + k) / 2.0).abs() < 1e-12);
    let middle = Mat::new(1, 1, vec![0.0]).unwrap();
    let expected = (-0.5f64).exp() - (1.0 + k) / 2.0;
    let f = model.decision(&middle).unwrap()[0];
    assert!((f - expected).abs() < 1e-12);
    assert!((model.anomaly(f) + expected / model.rho).abs() < 1e-12);
    // nu = 1: both are 1, whatever the kernel; rho is the highest that the
    // conditions allow, so the rows are on the boundary.
    let model = fit(1.0);
    assert_eq!(model.coefficients, [1.0, 1.0]);
    assert_eq!(model.convergence.bounded, 2);
    assert!((model.rho - (1.0 + k)).abs() < 1e-15);
    assert_close("all", &model.decision(&x).unwrap(), &[0.0; 2], 1e-15, 0.0);
}

/// What PATworks' test asks of a cloud of 200 rows in two variables, on one
/// drawn with NumPy: the nu-property, about nu of the rows flagged, the
/// conditions; and distant rows outside, the centre inside.
#[test]
fn one_class_flags_about_nu_of_the_calibration() {
    let cloud = &load("svm_reference.json")["cloud"];
    let x = matrix(&cloud["X"]);
    let n = x.rows as f64;
    for nu in [0.05, 0.1, 0.2] {
        let machine = MachineOptions {
            tolerance: 1e-6,
            ..MachineOptions::default()
        };
        let model = OneClass::fit(&x, &OneClassOptions { nu, machine }).unwrap();
        let sum: f64 = model.coefficients.iter().sum();
        assert!(model.convergence.converged);
        assert!((sum / (nu * n) - 1.0).abs() <= 1e-10);
        assert!(model.convergence.bounded as f64 / n <= nu);
        assert!(model.coefficients.len() as f64 / n >= nu - 1e-12);
        let decision = model.decision(&x).unwrap();
        let outside = decision.iter().filter(|f| model.anomaly(**f) > 0.0).count() as f64 / n;
        assert!(
            outside <= nu + 0.05 && outside >= nu / 3.0,
            "{nu}: {outside}"
        );
        assert!(worst_of_the_boundary(&model, &x, nu) < 1e-5);
        let far = Mat::new(2, 2, vec![10.0, 10.0, -8.0, 0.0]).unwrap();
        for f in model.decision(&far).unwrap() {
            assert!(model.anomaly(f) > 0.0);
        }
    }
    let default = OneClassOptions {
        nu: 0.1,
        ..OneClassOptions::default()
    };
    let model = OneClass::fit(&x, &default).unwrap();
    let centre = Mat::new(1, 2, vec![0.0, 0.0]).unwrap();
    assert!(model.anomaly(model.decision(&centre).unwrap()[0]) <= 0.0);
}

#[test]
fn one_class_constant_channels_memory_and_refusals() {
    let case = &load("svm_patworks.json")["constantChannels"];
    let x = matrix(&case["X"]);
    let constant = flat(&case["constant"]);
    let row = |i: usize| [x.row(i), &constant].concat();
    let wide: Vec<f64> = (0..x.rows).flat_map(row).collect();
    let wide = Mat::new(x.rows, x.cols + constant.len(), wide).unwrap();
    let options = OneClassOptions::default();
    let model = OneClass::fit(&wide, &options).unwrap();
    assert!(model.inputs.x_scale[3..].iter().all(|s| *s == 1.0));
    let alone = OneClass::fit(&x, &options).unwrap();
    let values = model.decision(&wide).unwrap();
    assert_close("constant", &values, &alone.decision(&x).unwrap(), 1e-9, 0.0);

    let cloud = matrix(&load("svm_reference.json")["cloud"]["X"]);
    let tight = |cache_size_mb| {
        let machine = MachineOptions {
            tolerance: 1e-10,
            cache_size_mb,
            ..MachineOptions::default()
        };
        OneClass::fit(&cloud, &OneClassOptions { nu: 0.1, machine }).unwrap()
    };
    let (whole, small) = (tight(128.0), tight(1e-2));
    // The whole memory is the solver's here (SVR gives it a third): 6 columns.
    assert_eq!(whole.convergence.kernel_cache_bytes, 8 * 200 * 200);
    assert_eq!(small.convergence.kernel_cache_bytes, 8 * 200 * 6);
    let (a, b) = (whole.decision(&cloud), small.decision(&cloud));
    assert_close("memory", &a.unwrap(), &b.unwrap(), 1e-8, 0.0);

    let id = |x: &Mat, change: &dyn Fn(&mut OneClassOptions)| {
        let mut options = OneClassOptions::default();
        change(&mut options);
        OneClass::fit(x, &options).unwrap_err().id
    };
    let positive = "MATLAB:validators:mustBePositive";
    assert_eq!(id(&x, &|o| o.nu = 0.0), positive);
    assert_eq!(id(&x, &|o| o.nu = 1.1), positive);
    assert_eq!(
        id(&x, &|o| o.machine.kernel_scale = Some(0.0)),
        "patworks:outliers:KernelScale"
    );
    let one = x.select_rows(&[0]);
    assert_eq!(id(&one, &|_| ()), "patworks:outliers:TooFewSamples");
    let huge = Mat::new(3, 1, vec![1e200, -3e200, 2e200]).unwrap();
    let linear = |o: &mut OneClassOptions| {
        o.machine.kernel = KernelKind::Linear;
        o.machine.scale = false;
    };
    assert_eq!(id(&huge, &linear), "patworks:outliers:NumericalRange");
    let narrow = x.select_columns(0, 2);
    assert_eq!(
        alone.decision(&narrow).unwrap_err().id,
        "patworks:estimator:FeatureMismatch"
    );
}

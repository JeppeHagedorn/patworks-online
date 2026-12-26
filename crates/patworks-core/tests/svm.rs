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

use common::{assert_close, flat, load, matrix, max_abs_diff};
use patworks_core::regressors::kernel::{kernel_matrix_svm, KernelKind, KernelSpec};
use patworks_core::svm::platt::{self, PlattSettings};
use patworks_core::svm::smo::{self, Formulation, Problem, SmoSettings, Solution};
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

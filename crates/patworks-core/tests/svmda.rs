//! SVMDA, a support vector machine for each pair of classes, against
//!
//! - what PATworks' own tests state for data given by formula
//!   (`svm_patworks.json`, tools/extract_svm_fixtures.py), with their
//!   tolerances;
//! - libsvm (`svm_reference.json`, tools/make_svm_reference.py): the optimum
//!   of every pair, votes and labels, and probabilities worked out there from
//!   the same inner folds, on drawn data and on beer;
//! - cases worked out by hand in the comments;
//! - the optimality conditions of every machine.
//!
//! The two solvers of its machines are tested in svm.rs.

mod common;

use common::{assert_close, flat, load, load_beer, matrix, max_abs_diff};
use patworks_core::class_metrics::Labels;
use patworks_core::regressors::kernel::KernelKind;
use patworks_core::svm::svmda::{
    pairwise_coupling, platt_probability, platt_sigmoid, probability_folds, vote, ClassWeights,
    Penalty, SolverChoice, Svmda, SvmdaOptions,
};
use patworks_core::svm::MachineOptions;
use patworks_core::Mat;
use serde_json::Value;

const OBJECTIVE: f64 = 1e-12;
const DECISION: f64 = 1e-8;

fn labels(value: &Value) -> Labels {
    let list = value.as_array().unwrap();
    if list[0].is_string() {
        text(list.iter().map(|v| v.as_str().unwrap()))
    } else {
        Labels::Numeric(flat(value))
    }
}

fn text<'a>(names: impl IntoIterator<Item = &'a str>) -> Labels {
    Labels::Text(names.into_iter().map(String::from).collect())
}

/// The options of a case, with the names of the JavaScript API.
fn options(value: &Value) -> SvmdaOptions {
    let number = |name: &str| value[name].as_f64();
    let base = SvmdaOptions::default();
    SvmdaOptions {
        penalty: match number("nu") {
            Some(nu) => Penalty::Nu(nu),
            None => Penalty::Cost {
                box_constraint: number("boxConstraint").unwrap_or(1.0),
                weights: match &value["classWeights"] {
                    Value::String(_) => ClassWeights::Balanced,
                    Value::Array(_) => ClassWeights::Each(flat(&value["classWeights"])),
                    _ => ClassWeights::Equal,
                },
            },
        },
        probability: number("seed").map(|seed| seed as u32),
        machine: MachineOptions {
            kernel: KernelKind::parse(value["kernel"].as_str().unwrap_or("linear"), true).unwrap(),
            kernel_scale: number("kernelScale"),
            degree: value["degree"].as_i64().unwrap_or(3) as i32,
            coef0: number("coef0").unwrap_or(1.0),
            scale: value["scale"].as_bool().unwrap_or(true),
            tolerance: number("tolerance").unwrap_or(1e-3),
            max_iterations: number("maxIterations").unwrap_or(1e5) as usize,
            ..base.machine
        },
        ..base
    }
}

fn shifted(x: &Mat, by: f64) -> Mat {
    Mat::new(x.rows, x.cols, x.data.iter().map(|v| v + by).collect()).unwrap()
}

fn mismatch(result: Result<Svmda, patworks_core::Error>) -> (String, String) {
    let error = result.unwrap_err();
    (error.id.to_string(), error.message.clone())
}

/// The largest violation of the optimality conditions of any machine: on its
/// own rows a multiplier of 0 needs a margin of at least 1, one at its bound at
/// most 1, one between exactly 1, and `y' a` is 0.
fn worst_condition(model: &Svmda, x: &Mat, truth: &Labels) -> f64 {
    let margins = model.diagnose(x).unwrap().margins;
    let codes = truth.classes_and_codes().1;
    let mut worst = 0.0f64;
    for (t, machine) in model.machines.iter().enumerate() {
        let mut alpha = vec![(0.0, f64::INFINITY); x.rows];
        for (k, &i) in machine.support.iter().enumerate() {
            let side = if codes[i] == machine.classes.0 {
                1.0
            } else {
                -1.0
            };
            alpha[i] = (side * machine.coefficients[k], machine.upper_bounds[k]);
            assert!(alpha[i].0 > 0.0 && alpha[i].0 <= alpha[i].1, "off the box");
        }
        worst = worst.max(machine.coefficients.iter().sum::<f64>().abs());
        for i in 0..x.rows {
            let side = match codes[i] {
                k if k == machine.classes.0 => 1.0,
                k if k == machine.classes.1 => -1.0,
                _ => {
                    assert_eq!(alpha[i].0, 0.0, "a row of another class");
                    continue;
                }
            };
            let margin = side * margins.get(i, t);
            let (a, bound) = alpha[i];
            if a < bound * (1.0 - 1e-14) {
                worst = worst.max(1.0 - margin);
            }
            if a > 0.0 {
                worst = worst.max(margin - 1.0);
            }
        }
    }
    worst
}

#[test]
fn cases_of_patworks_tests() {
    let all = &load("svm_patworks.json")["classifiers"];
    let fit = |case: &Value| {
        Svmda::fit(
            &matrix(&case["X"]),
            &labels(&case["labels"]),
            &options(&case["options"]),
        )
        .unwrap()
    };
    let num = |v: &Value| v.as_f64().unwrap();

    let case = &all["linear"];
    let (model, expect) = (fit(case), &case["expect"]);
    let machine = &model.machines[0];
    let (weight, intercept) = machine.linear.as_ref().unwrap();
    assert!((weight[0] - num(&expect["weight"])).abs() <= num(&expect["tol"]));
    assert!((intercept - num(&expect["intercept"])).abs() <= num(&expect["tol"]));
    let said = model.diagnose(&matrix(&case["Xnew"])).unwrap();
    assert_eq!(
        model.classes.select(&said.labels),
        labels(&expect["labels"])
    );
    assert!(model.converged() && machine.primal.unwrap().1 < num(&expect["gap"]));
    assert!(machine.convergence.kkt_residual < num(&expect["kkt"]));

    // The centre is taken off before the weights: no digits are lost far from 0.
    let case = &all["centred"];
    let (x, offset) = (matrix(&case["X"]), num(&case["offset"]));
    let far = Svmda::fit(
        &shifted(&x, offset),
        &labels(&case["labels"]),
        &options(&case["options"]),
    )
    .unwrap();
    let new = matrix(&case["Xnew"]);
    assert_close(
        "margins",
        &far.diagnose(&shifted(&new, offset)).unwrap().margins.data,
        &fit(case).diagnose(&new).unwrap().margins.data,
        num(&case["tol"]),
        0.0,
    );
    let machine = &far.machines[0];
    let (weight, intercept) = machine.linear.as_ref().unwrap();
    assert_eq!(*intercept, machine.bias - far.inputs.x_mean[0] * weight[0]);

    let case = &all["tinyCost"];
    let (model, expect) = (fit(case), &case["expect"]);
    let machine = &model.machines[0];
    let tol = num(&expect["relTol"]);
    assert_close(
        "weight",
        &machine.linear.as_ref().unwrap().0,
        &[num(&expect["weight"])],
        0.0,
        tol,
    );
    let alpha: Vec<f64> = machine.coefficients.iter().map(|b| b.abs()).collect();
    assert_close("alpha", &alpha, &flat(&expect["alpha"]), 0.0, tol);
    assert!(model.converged() && machine.primal.unwrap().1 < num(&expect["gap"]));

    let case = &all["unequalWeights"];
    let (model, expect) = (fit(case), &case["expect"]);
    let machine = &model.machines[0];
    let (weight, intercept) = machine.linear.as_ref().unwrap();
    assert!((weight[0] - num(&expect["weight"])).abs() <= num(&expect["tol"]));
    assert!((intercept - num(&expect["intercept"])).abs() <= num(&expect["tol"]));
    assert!(model.converged() && machine.primal.unwrap().1 < num(&expect["gap"]));
    assert!(machine.convergence.kkt_residual < num(&expect["kkt"]));

    let case = &all["translated"];
    let (x, offset) = (matrix(&case["X"]), num(&case["offset"]));
    let far = Svmda::fit(
        &shifted(&x, offset),
        &labels(&case["labels"]),
        &options(&case["options"]),
    )
    .unwrap();
    let (near, far) = (
        fit(case).diagnose(&x).unwrap(),
        far.diagnose(&shifted(&x, offset)).unwrap(),
    );
    assert_eq!(near.labels, far.labels);
    assert_close(
        "scores",
        &far.scores.data,
        &near.scores.data,
        num(&case["tol"]),
        0.0,
    );

    let case = &all["exclusiveOr"];
    let model = fit(case);
    let said = model.diagnose(&matrix(&case["X"])).unwrap();
    assert_eq!(model.classes.select(&said.labels), labels(&case["labels"]));
    assert!(model.converged());

    let case = &all["duplicates"];
    let (model, expect) = (fit(case), &case["expect"]);
    let machine = &model.machines[0];
    assert!(model
        .diagnose(&Mat::zeros(2, 2))
        .unwrap()
        .scores
        .is_finite());
    assert!(model.converged() && machine.equality_residual < num(&expect["equality"]));
    assert!(machine.primal.unwrap().1 < num(&expect["gap"]));
}

#[test]
fn three_classes_of_patworks_tests() {
    let all = &load("svm_patworks.json")["classifiers"];
    let case = &all["threeClasses"];
    let (x, y, expect) = (matrix(&case["X"]), labels(&case["labels"]), &case["expect"]);
    let model = Svmda::fit(&x, &y, &SvmdaOptions::default()).unwrap();
    let said = model.diagnose(&x).unwrap();
    assert_eq!(model.classes.select(&said.labels), y);
    assert_eq!(model.classes, Labels::Numeric(vec![-3.0, 7.0, 21.0]));
    assert_close(
        "mean",
        &model.inputs.x_mean,
        &flat(&expect["mean"]),
        1e-14,
        0.0,
    );
    assert_eq!(model.inputs.kernel_scale, None);
    assert_eq!(
        model.machines.iter().map(|m| m.classes).collect::<Vec<_>>(),
        [(0, 1), (0, 2), (1, 2)]
    );

    let rbf = |kernel_scale: Option<f64>, tolerance: f64, cache_size_mb: f64, max: usize| {
        let machine = MachineOptions {
            kernel_scale,
            tolerance,
            cache_size_mb,
            max_iterations: max,
            ..MachineOptions::default()
        };
        let options = SvmdaOptions {
            machine,
            ..SvmdaOptions::default()
        };
        Svmda::fit(&x, &y, &options).unwrap()
    };
    let auto = rbf(None, 1e-3, 128.0, 100_000);
    let width = auto.inputs.kernel_scale.unwrap();
    let tol = expect["kernelScaleRelTol"].as_f64().unwrap();
    assert!((width / expect["kernelScale"].as_f64().unwrap() - 1.0).abs() <= tol);
    let fixed = rbf(Some(width), 1e-3, 128.0, 100_000);
    let of = |model: &Svmda, x: &Mat| model.diagnose(x).unwrap().scores.data;
    assert_close("fixed width", &of(&fixed, &x), &of(&auto, &x), 1e-12, 0.0);

    // Less memory than the kernel values need, for the fit and for many rows.
    let (whole, little) = (
        rbf(None, 1e-6, 8.0, 100_000),
        rbf(None, 1e-6, 1e-3, 100_000),
    );
    let many = x.select_rows(&(0..35 * 36).map(|i| i % 36).collect::<Vec<_>>());
    let tol = expect["cacheTol"].as_f64().unwrap();
    assert_close("memory", &of(&little, &many), &of(&whole, &many), tol, 0.0);
    for machine in whole.machines.iter().chain(&little.machines) {
        assert!(machine.convergence.converged && machine.convergence.kkt_residual <= 1e-6);
        assert!(machine.equality_residual < 1e-10 && machine.primal.unwrap().1 <= 30.0 * 1e-6);
    }

    let stopped = Svmda::fit(
        &x,
        &y,
        &SvmdaOptions {
            machine: MachineOptions {
                max_iterations: 1,
                ..SvmdaOptions::default().machine
            },
            ..SvmdaOptions::default()
        },
    )
    .unwrap();
    assert!(!stopped.converged() && stopped.diagnose(&x).unwrap().scores.is_finite());
}

/// The width from 500 of 600 rows, and of rows that are all equal; channels
/// that do not vary change nothing.
#[test]
fn widths_and_constant_channels_of_patworks_tests() {
    let fixture = load("svm_patworks.json");
    let case = &fixture["classifiers"]["manyRows"];
    let at = |i: f64| [(i / 7.0).sin(), (i / 11.0).cos(), (i % 13.0) / 13.0];
    let x: Vec<f64> = (1..=600).flat_map(|i| at(i as f64)).collect();
    let y = Labels::Numeric(x.chunks(3).map(|r| 1.0 + f64::from(r[0] > 0.0)).collect());
    let x = Mat::new(600, 3, x).unwrap();
    let model = Svmda::fit(&x, &y, &options(&case["options"])).unwrap();
    let expect = &case["expect"];
    let width = expect["kernelScale"].as_f64().unwrap();
    assert_close(
        "width",
        &[model.inputs.kernel_scale.unwrap()],
        &[width],
        0.0,
        expect["relTol"].as_f64().unwrap(),
    );
    let ones = Mat::new(4, 2, vec![1.0; 8]).unwrap();
    let same = Svmda::fit(
        &ones,
        &Labels::Numeric(vec![1.0, 1.0, 2.0, 2.0]),
        &options(&case["options"]),
    )
    .unwrap();
    assert_eq!(same.inputs.kernel_scale, Some(1.0));

    let case = &fixture["constantChannels"];
    let (x, y) = (matrix(&case["X"]), flat(&case["y"]));
    let (constant, moved) = (flat(&case["constant"]), case["moved"].as_f64().unwrap());
    let mut sorted = y.clone();
    sorted.sort_by(f64::total_cmp);
    let median = (sorted[11] + sorted[12]) / 2.0;
    let y = Labels::Numeric(y.iter().map(|v| f64::from(*v > median)).collect());
    let beside = |by: f64| {
        let rows = (0..x.rows).flat_map(|i| {
            let more = constant.iter().map(move |v| v + by);
            x.row(i).iter().copied().chain(more)
        });
        Mat::new(x.rows, x.cols + constant.len(), rows.collect()).unwrap()
    };
    let rbf = SvmdaOptions {
        machine: MachineOptions::default(),
        ..SvmdaOptions::default()
    };
    let model = Svmda::fit(&beside(0.0), &y, &rbf).unwrap();
    assert!(model.inputs.x_scale[x.cols..].iter().all(|s| *s == 1.0));
    let reference = Svmda::fit(&x, &y, &rbf).unwrap().diagnose(&x).unwrap();
    assert_eq!(
        model.diagnose(&beside(moved)).unwrap().labels,
        reference.labels
    );
}

fn check_against_libsvm(name: &str, x: &Mat, truth: &Labels, new: &Mat, case: &Value) {
    let given = options(&case["options"]);
    for solver in [SolverChoice::Auto, SolverChoice::Wss2] {
        let name = format!("{name} {} {solver:?}", case["options"]);
        let mut options = SvmdaOptions {
            solver,
            ..given.clone()
        };
        options.machine.tolerance = 1e-10;
        let model = Svmda::fit(x, truth, &options).unwrap();
        assert!(model.converged(), "{name}");
        assert!(worst_condition(&model, x, truth) < 1e-8, "{name}");
        assert_close(
            "weights",
            &model.weights,
            &flat(&case["weights"]),
            1e-15,
            0.0,
        );
        if let Some(width) = case["kernelScale"].as_f64() {
            assert!((model.inputs.kernel_scale.unwrap() / width - 1.0).abs() < 1e-12);
        }
        let said = model.diagnose(new).unwrap();
        let (pairs, count) = (model.machines.len(), model.classes.len());
        let margins = matrix(&case["margins"]);
        // Platt's solver leaves the offset anywhere between the optimal ones.
        let platt = solver == SolverChoice::Auto && !matches!(options.penalty, Penalty::Nu(_));
        let (mut one_offset, mut one_in_folds) = (true, true);
        for (t, machine) in model.machines.iter().enumerate() {
            let expect = &case["machines"][t];
            let report = &machine.convergence;
            // Of the problem that is solved: divided by the square of the margin
            // r, the value has the error of r and not only its square.
            let undivided = |objective: f64, r: Option<f64>| objective * r.unwrap_or(1.0).powi(2);
            let optimum = undivided(
                expect["dualObjective"].as_f64().unwrap(),
                expect["margin"].as_f64(),
            );
            let reached = undivided(report.dual_objective, machine.margin);
            assert!(
                (reached / optimum - 1.0).abs() < OBJECTIVE,
                "{name}: {reached} vs {optimum}"
            );
            assert_eq!(
                report.bounded as u64,
                expect["bounded"].as_u64().unwrap(),
                "{name}"
            );
            let mut all = vec![0.0; x.rows];
            for (i, b) in machine.support.iter().zip(&machine.coefficients) {
                all[*i] = *b;
            }
            assert_close(&name, &all, &flat(&expect["coefficients"]), 1e-7, 0.0);
            assert_eq!(machine.margin.is_some(), expect["margin"].is_number());
            if let Some(r) = machine.margin {
                assert!((r - expect["margin"].as_f64().unwrap()).abs() < DECISION);
            }
            if expect["oneOffsetInFolds"] == Value::Bool(false) {
                one_in_folds = false;
            }
            if platt && expect["oneOffset"] == Value::Bool(false) {
                one_offset = false;
                continue;
            }
            assert!((machine.bias - expect["bias"].as_f64().unwrap()).abs() < DECISION);
            let column = |m: &Mat| (0..new.rows).map(|i| m.get(i, t)).collect::<Vec<_>>();
            assert_close(
                &name,
                &column(&said.margins),
                &column(&margins),
                DECISION,
                0.0,
            );
        }
        if one_offset {
            assert_eq!(said.votes.data, flat(&case["votes"]), "{name}");
            assert_close(
                &name,
                &said.scores.data,
                &flat(&case["scores"]),
                DECISION,
                0.0,
            );
            assert_eq!(model.classes.select(&said.labels), labels(&case["labels"]));
        }
        assert_eq!((said.margins.cols, said.scores.cols), (pairs, count));

        let Some(seed) = options.probability else {
            assert!(said.probabilities.is_none());
            continue;
        };
        let classes: Vec<(usize, usize)> = model.machines.iter().map(|m| m.classes).collect();
        let folds = probability_folds(&truth.classes_and_codes().1, &classes, seed);
        for (t, of_pair) in folds.iter().enumerate() {
            let of_pair: Vec<f64> = of_pair.iter().map(|f| *f as f64).collect();
            assert_eq!(of_pair, flat(&case["machines"][t]["folds"]), "{name}");
        }
        if platt && !(one_offset && one_in_folds) {
            continue;
        }
        for (t, machine) in model.machines.iter().enumerate() {
            let (a, b) = machine.sigmoid.unwrap();
            let expect = flat(&case["machines"][t]["sigmoid"]);
            // The fit of the sigmoid ends at a gradient of 1e-5.
            assert_close(&name, &[a, b], &expect, 2e-5, 0.0);
        }
        let probabilities = said.probabilities.unwrap();
        for i in 0..new.rows {
            assert!((probabilities.row(i).iter().sum::<f64>() - 1.0).abs() < 1e-10);
        }
        let given = flat(&case["probabilities"]);
        assert_close(&name, &probabilities.data, &given, 1e-5, 0.0);
        // The equations that the iteration ends near.
        let equations = flat(&case["equations"]);
        assert_close(&name, &probabilities.data, &equations, 5e-3, 0.0);
    }
}

#[test]
fn drawn_clouds_against_libsvm() {
    let reference = load("svm_reference.json");
    for group in ["threeClouds", "twoClouds"] {
        let data = &reference[group];
        let (x, y, new) = (
            matrix(&data["X"]),
            labels(&data["labels"]),
            matrix(&data["Xnew"]),
        );
        for case in data["cases"].as_array().unwrap() {
            check_against_libsvm(group, &x, &y, &new, case);
        }
    }
}

#[test]
fn beer_against_libsvm() {
    let (beer, reference) = (load_beer(), load("svm_reference.json"));
    let x = matrix(&beer["calibration"]["X"]);
    let new = matrix(&beer["test"]["X"]);
    let y = labels(&reference["beer"]["extract"]);
    for case in reference["beer"]["classes"].as_array().unwrap() {
        check_against_libsvm("beer", &x, &y, &new, case);
    }
}

/// The nu-property of each pair: at most a share nu of its rows on the wrong
/// side of the margin, at least nu support vectors.
#[test]
fn nu_has_the_nu_property() {
    let data = &load("svm_reference.json")["threeClouds"];
    let (x, y) = (matrix(&data["X"]), labels(&data["labels"]));
    let codes = y.classes_and_codes().1;
    let size = |k: usize| codes.iter().filter(|c| **c == k).count();
    for nu in [0.2, 0.4, 0.6] {
        let options = SvmdaOptions {
            penalty: Penalty::Nu(nu),
            machine: MachineOptions {
                tolerance: 1e-6,
                ..MachineOptions::default()
            },
            ..SvmdaOptions::default()
        };
        let model = Svmda::fit(&x, &y, &options).unwrap();
        let margins = model.diagnose(&x).unwrap().margins;
        for (t, machine) in model.machines.iter().enumerate() {
            let (first, second) = machine.classes;
            let n = (size(first) + size(second)) as f64;
            let wrong = (0..x.rows).filter(|&i| {
                let margin = margins.get(i, t);
                (codes[i] == first && margin < 1.0 - 1e-4)
                    || (codes[i] == second && -margin < 1.0 - 1e-4)
            });
            assert!(wrong.count() as f64 <= nu * n + 1e-9, "nu {nu}");
            assert!(machine.support.len() as f64 >= nu * n - 1e-9, "nu {nu}");
        }
    }
}

/// Rows x = -1 (class a) and 1 (b), linear kernel, not scaled: `y' a = 0` gives
/// both the multiplier t, w = -2 t and the dual objective 2 t - 2 t^2, highest at
/// t = 1/2 where f = -x has the margin 1. With C = 1/5, t = C and w = -2/5; the
/// objective is 2/5 - 2/25, and any offset up to 3/5 on either side is optimal.
/// The nu form fixes t = nu, f = -2 nu x has the margin 2 nu, and divided by it is
/// -x for every nu; its objective -2 nu^2 becomes -1/2.
#[test]
fn two_rows_by_hand() {
    let x = Mat::new(2, 1, vec![-1.0, 1.0]).unwrap();
    let y = text(["a", "b"]);
    let raw = |penalty: Penalty, solver| SvmdaOptions {
        penalty,
        solver,
        machine: MachineOptions {
            scale: false,
            tolerance: 1e-10,
            ..SvmdaOptions::default().machine
        },
        ..SvmdaOptions::default()
    };
    let cost = |c: f64| Penalty::Cost {
        box_constraint: c,
        weights: ClassWeights::Equal,
    };
    let new = Mat::new(3, 1, vec![-3.0, 0.0, 0.5]).unwrap();
    for solver in [SolverChoice::Auto, SolverChoice::Wss2] {
        let model = Svmda::fit(&x, &y, &raw(cost(1.0), solver)).unwrap();
        let machine = &model.machines[0];
        assert_close("t", &machine.coefficients, &[0.5, -0.5], 1e-10, 0.0);
        assert_eq!(
            (machine.support.clone(), machine.classes),
            (vec![0, 1], (0, 1))
        );
        assert!((machine.convergence.dual_objective - 0.5).abs() < 1e-10);
        let said = model.diagnose(&new).unwrap();
        assert_close("f", &said.margins.data, &[3.0, 0.0, -0.5], 1e-9, 0.0);
        // Votes, and a third of f / (1 + |f|) for the one pair: 3/4 and 1/3.
        assert_eq!(said.votes.data[..2], [1.0, 0.0]);
        assert_eq!(said.votes.data[4..], [0.0, 1.0]);
        assert_close("s", &said.scores.data[..2], &[1.25, -0.25], 1e-9, 0.0);
        let last = [-1.0 / 9.0, 1.0 + 1.0 / 9.0];
        assert_close("s", &said.scores.data[4..], &last, 1e-9, 0.0);

        let model = Svmda::fit(&x, &y, &raw(cost(0.2), solver)).unwrap();
        let machine = &model.machines[0];
        assert_close("C", &machine.coefficients, &[0.2, -0.2], 1e-15, 0.0);
        assert_eq!(machine.convergence.bounded, 2);
        assert_close(
            "w",
            &machine.linear.as_ref().unwrap().0,
            &[-0.4],
            1e-15,
            0.0,
        );
        assert!((machine.convergence.dual_objective - 0.32).abs() < 1e-14);
        assert!(machine.bias.abs() <= 0.6 + 1e-9);
    }
    for nu in [0.3, 1.0] {
        let model = Svmda::fit(&x, &y, &raw(Penalty::Nu(nu), SolverChoice::Auto)).unwrap();
        let machine = &model.machines[0];
        assert!((machine.margin.unwrap() - 2.0 * nu).abs() < 1e-12);
        assert_eq!(machine.margin_found, machine.margin);
        assert!((machine.convergence.dual_objective + 0.5).abs() < 1e-12);
        assert_close("t / r", &machine.coefficients, &[0.5, -0.5], 1e-12, 0.0);
        let said = model.diagnose(&new).unwrap();
        assert_close("nu", &said.margins.data, &[3.0, 0.0, -0.5], 1e-12, 0.0);
    }
}

/// Rows of a at -2 and 2, of b at -1 and 1: up to nu = 1 the multipliers of
/// each class can balance around 0, so w = 0 is the best and its margin is 0.
/// What the solver finds is of the size of its tolerance, whatever it is, and
/// `margin_found` keeps it where `margin` is the 1 of the fallback. With
/// b moved to 5 and 6 there is a margin, far above the tolerance.
#[test]
fn no_margin_where_the_classes_overlap_more_than_nu_allows() {
    let y = text(["a", "a", "b", "b"]);
    for tolerance in [1e-3, 1e-6, 1e-9] {
        for nu in [0.3, 0.6, 0.8] {
            let options = SvmdaOptions {
                penalty: Penalty::Nu(nu),
                machine: MachineOptions {
                    scale: false,
                    tolerance,
                    ..SvmdaOptions::default().machine
                },
                ..SvmdaOptions::default()
            };
            let fit = |b: [f64; 2]| {
                let x = Mat::new(4, 1, vec![-2.0, 2.0, b[0], b[1]]).unwrap();
                Svmda::fit(&x, &y, &options).unwrap().machines[0].clone()
            };
            let machine = fit([-1.0, 1.0]);
            assert!(machine.convergence.converged);
            let found = machine.margin_found.unwrap();
            assert!(found <= 2.0 * tolerance, "nu {nu}: {found}");
            assert_eq!(machine.margin, Some(if found > 0.0 { found } else { 1.0 }));
            let apart = fit([5.0, 6.0]);
            assert_eq!(apart.margin_found, apart.margin);
            assert!(apart.margin.unwrap() > 0.1, "nu {nu}");
        }
    }
}

/// Three machines, one row: a beats b by 1, c beats a by 3, b beats c by 1/2.
/// One vote each. Tie-break: a 1/2 - 3/4, b -1/2 + 1/3, c 3/4 - 1/3, over 9: the
/// highest is c. And a value of 0 is a vote for the first.
#[test]
fn votes_by_hand() {
    let margins = Mat::new(2, 3, vec![1.0, -3.0, 0.5, 0.0, 0.0, 0.0]).unwrap();
    let (votes, scores, labels) = vote(&margins, 3);
    assert_eq!(votes.data, [1.0, 1.0, 1.0, 2.0, 1.0, 0.0]);
    let tie = [-0.25 / 9.0, (-1.0 / 6.0) / 9.0, (5.0 / 12.0) / 9.0];
    let expect = [1.0 + tie[0], 1.0 + tie[1], 1.0 + tie[2], 2.0, 1.0, 0.0];
    assert_close("scores", &scores.data, &expect, 1e-15, 0.0);
    assert_eq!(labels, [2, 0]);
}

/// Weights of classes with 3 and 1 rows: 4 / (2 * 3) and 4 / (2 * 1), and with
/// weights the bound of each multiplier.
#[test]
fn weights_of_the_classes() {
    let x = Mat::new(4, 1, vec![0.0, 1.0, 2.0, 1.5]).unwrap();
    let y = Labels::Numeric(vec![5.0, 5.0, 5.0, -1.0]);
    let with = |weights: ClassWeights| SvmdaOptions {
        penalty: Penalty::Cost {
            box_constraint: 0.3,
            weights,
        },
        ..SvmdaOptions::default()
    };
    let model = Svmda::fit(&x, &y, &with(ClassWeights::Balanced)).unwrap();
    // -1 is the first class, as sorted.
    assert_close("balanced", &model.weights, &[2.0, 4.0 / 6.0], 1e-15, 0.0);
    let codes = [1, 1, 1, 0];
    for (i, bound) in model.machines[0]
        .support
        .iter()
        .zip(&model.machines[0].upper_bounds)
    {
        assert_eq!(*bound, 0.3 * model.weights[codes[*i]]);
    }
    let each = with(ClassWeights::Each(vec![2.0, 4.0 / 6.0]));
    let same = Svmda::fit(&x, &y, &each).unwrap();
    assert_eq!(
        same.machines[0].coefficients,
        model.machines[0].coefficients
    );
    // Text sorts by its code units.
    let named = Svmda::fit(&x, &text(["b", "b", "b", "B"]), &with(ClassWeights::Equal)).unwrap();
    assert_eq!(named.classes, text(["B", "b"]));
}

/// f = 1 and -1, one row each: the targets are 2/3 and 1/3, so 1 / (1 + e^A) =
/// 2/3 and B = 0, A = -ln 2. Turned round, A = ln 2.
#[test]
fn sigmoid_by_hand() {
    let half = std::f64::consts::LN_2;
    let (a, b) = platt_sigmoid(&[1.0, -1.0], &[1.0, -1.0]);
    assert_close("sigmoid", &[a, b], &[-half, 0.0], 1e-6, 0.0);
    let (a, b) = platt_sigmoid(&[1.0, -1.0], &[-1.0, 1.0]);
    assert_close("sigmoid", &[a, b], &[half, 0.0], 1e-6, 0.0);
    assert_close(
        "half",
        &[platt_probability(5.0, 0.0, 0.0)],
        &[0.5],
        0.0,
        0.0,
    );
    // Far out it neither overflows nor leaves [0, 1].
    assert_eq!(platt_probability(1e6, 1.0, 0.0), 0.0);
    assert_eq!(platt_probability(1e6, -1.0, 0.0), 1.0);
}

#[test]
fn coupling() {
    let case = &load("svm_patworks.json")["classifiers"]["coupling"];
    let p = matrix(&case["p"]);
    let pairs = [(0, 1), (0, 2), (1, 2)];
    let of = |i: usize| pairs.map(|(j, k)| p.get(i, j) / (p.get(i, j) + p.get(i, k)));
    let pairwise = Mat::new(2, 3, (0..2).flat_map(of).collect()).unwrap();
    let out = pairwise_coupling(&pairwise, 3);
    let tol = case["tol"].as_f64().unwrap();
    assert_close("coupling", &out.data, &p.data, tol, 0.0);
    // Two classes: the pair's own, kept off 0 and 1.
    let two = pairwise_coupling(&Mat::new(2, 1, vec![0.7, 1.0]).unwrap(), 2);
    let expect = [0.7, 1.0 - 0.7, 1.0 - 1e-7, 1.0 - (1.0 - 1e-7)];
    assert_close("two", &two.data, &expect, 0.0, 0.0);
}

/// The inner folds: at most five, the rows of a class spread over them as evenly
/// as can be, and all the rows too; the same for the same seed.
#[test]
fn inner_folds() {
    let codes: Vec<usize> = (0..23).map(|i| [0, 1, 1, 2][i % 4]).collect();
    let pairs = [(0, 1), (0, 2), (1, 2)];
    let folds = probability_folds(&codes, &pairs, 2300);
    assert_eq!(folds, probability_folds(&codes, &pairs, 2300));
    assert_ne!(folds, probability_folds(&codes, &pairs, 2301));
    for ((first, second), folds) in pairs.iter().zip(&folds) {
        let sides: Vec<usize> = codes
            .iter()
            .copied()
            .filter(|k| k == first || k == second)
            .collect();
        assert_eq!(sides.len(), folds.len());
        let spread = |of: &dyn Fn(usize) -> bool| {
            let counts: Vec<usize> = (0..5)
                .map(|f| (0..folds.len()).filter(|&i| folds[i] == f && of(i)).count())
                .collect();
            counts.iter().max().unwrap() - counts.iter().min().unwrap()
        };
        assert!(spread(&|_| true) <= 1 && folds.iter().all(|f| *f < 5));
        assert!(spread(&|i| sides[i] == *first) <= 1);
        assert!(spread(&|i| sides[i] == *second) <= 1);
    }
    assert_eq!(probability_folds(&[0, 1], &[(0, 1)], 1), [[0, 1]]);
}

/// Probabilities follow the decision value of two classes. A class with one row
/// is missing from the machine that judges it, which then says -1 or 1 for the
/// other class (LIBSVM's convention): with one row each the sigmoid is upside
/// down, and the labels, which come from the votes, are not.
#[test]
fn probabilities_of_two_classes() {
    let data = &load("svm_reference.json")["twoClouds"];
    let (x, y) = (matrix(&data["X"]), labels(&data["labels"]));
    let options = SvmdaOptions {
        probability: Some(2300),
        ..SvmdaOptions::default()
    };
    let model = Svmda::fit(&x, &y, &options).unwrap();
    let said = model.diagnose(&x).unwrap();
    let p = said.probabilities.unwrap();
    let mut order: Vec<usize> = (0..x.rows).collect();
    order.sort_by(|a, b| said.margins.data[*a].total_cmp(&said.margins.data[*b]));
    for pair in order.windows(2) {
        assert!(p.get(pair[1], 0) - p.get(pair[0], 0) >= -1e-12);
    }
    let again = Svmda::fit(&x, &y, &options).unwrap();
    assert_eq!(again.machines[0].sigmoid, model.machines[0].sigmoid);
    let other = SvmdaOptions {
        probability: Some(1),
        ..SvmdaOptions::default()
    };
    let other = Svmda::fit(&x, &y, &other).unwrap();
    assert_ne!(other.machines[0].sigmoid, model.machines[0].sigmoid);
    // The seed moves the probabilities alone.
    assert_eq!(
        other.machines[0].coefficients,
        model.machines[0].coefficients
    );

    let two = Mat::new(2, 1, vec![-1.0, 1.0]).unwrap();
    let model = Svmda::fit(&two, &text(["a", "b"]), &options).unwrap();
    let (a, b) = model.machines[0].sigmoid.unwrap();
    let expect = [std::f64::consts::LN_2, 0.0];
    assert_close("one row each", &[a, b], &expect, 1e-6, 0.0);
    let said = model.diagnose(&two).unwrap();
    assert_eq!(said.labels, [0, 1]);
    assert!(said.probabilities.unwrap().get(0, 0) < 0.5);
}

/// The nu of an inner fold is lowered to what its rows allow: nu at the limit
/// of the pair, above that of some folds.
#[test]
fn nu_at_its_limit_with_probabilities() {
    let x = Mat::new(12, 1, (0..12).map(|i| f64::from(i * i % 17)).collect()).unwrap();
    let y = Labels::Numeric((0..12).map(|i| f64::from(i < 4)).collect());
    let options = SvmdaOptions {
        penalty: Penalty::Nu(2.0 * 4.0 / 12.0),
        probability: Some(5),
        machine: MachineOptions::default(),
        ..SvmdaOptions::default()
    };
    let model = Svmda::fit(&x, &y, &options).unwrap();
    let (a, b) = model.machines[0].sigmoid.unwrap();
    assert!(a.is_finite() && b.is_finite());
}

/// Units do not matter: each variable is centred and scaled, and the weights are
/// those of the variables as they come.
#[test]
fn units_and_weights() {
    let data = &load("svm_reference.json")["threeClouds"];
    let (x, y) = (matrix(&data["X"]), labels(&data["labels"]));
    let other: Vec<f64> = x
        .data
        .chunks(2)
        .flat_map(|r| [1e3 * r[0] - 5e4, 1e-6 * r[1]])
        .collect();
    let other = Mat::new(x.rows, 2, other).unwrap();
    let tight = SvmdaOptions {
        machine: MachineOptions {
            tolerance: 1e-9,
            ..SvmdaOptions::default().machine
        },
        penalty: Penalty::Cost {
            box_constraint: 5.0,
            weights: ClassWeights::Equal,
        },
        ..SvmdaOptions::default()
    };
    let (model, moved) = (
        Svmda::fit(&x, &y, &tight).unwrap(),
        Svmda::fit(&other, &y, &tight).unwrap(),
    );
    let (a, b) = (model.diagnose(&x).unwrap(), moved.diagnose(&other).unwrap());
    assert!(max_abs_diff(&a.margins.data, &b.margins.data) < 1e-7);
    for (t, machine) in model.machines.iter().enumerate() {
        let (weight, intercept) = machine.linear.as_ref().unwrap();
        for i in 0..x.rows {
            let f = x.get(i, 0) * weight[0] + x.get(i, 1) * weight[1] + intercept;
            assert!((f - a.margins.get(i, t)).abs() < 1e-12);
        }
    }
}

#[test]
fn refusals() {
    let case = &load("svm_patworks.json")["classifiers"]["refused"];
    let sizes = flat(&case["sizes"]);
    let n = (sizes[0] + sizes[1]) as usize;
    let x = Mat::new(n, 1, (0..n).map(|i| i as f64).collect()).unwrap();
    let y = text((0..n).map(|i| if (i as f64) < sizes[0] { "a" } else { "b" }));
    let base = SvmdaOptions::default;
    let nu = |nu: f64, solver| SvmdaOptions {
        penalty: Penalty::Nu(nu),
        solver,
        ..base()
    };
    let (id, message) = mismatch(Svmda::fit(
        &x,
        &y,
        &nu(case["nu"].as_f64().unwrap(), SolverChoice::Auto),
    ));
    assert_eq!(id, "patworks:classification:InfeasibleNu");
    assert!(
        message.contains("0.5") && message.contains("\"a\" and \"b\""),
        "{message}"
    );
    let limit = case["limit"].as_f64().unwrap();
    assert!(Svmda::fit(&x, &y, &nu(limit, SolverChoice::Auto)).is_ok());
    let id = |options: SvmdaOptions| mismatch(Svmda::fit(&x, &y, &options)).0;
    assert_eq!(
        id(nu(0.2, SolverChoice::Platt)),
        "patworks:classification:Solver"
    );
    assert_eq!(
        id(nu(0.0, SolverChoice::Auto)),
        "MATLAB:validators:mustBePositive"
    );
    let cost = |box_constraint: f64, weights: ClassWeights| SvmdaOptions {
        penalty: Penalty::Cost {
            box_constraint,
            weights,
        },
        ..base()
    };
    let weights = "patworks:classification:ClassWeights";
    let each = ClassWeights::Each;
    assert_eq!(id(cost(1.0, each(vec![]))), weights);
    assert_eq!(id(cost(1.0, each(vec![1.0, 0.0]))), weights);
    assert_eq!(id(cost(1e300, each(vec![1e300, 1.0]))), weights);
    let (id_of, message) = mismatch(Svmda::fit(&x, &y, &cost(1.0, each(vec![1.0; 3]))));
    assert_eq!(id_of, weights);
    assert!(message.contains("3 values for 2 classes") && message.contains("\"a\", \"b\""));
    assert_eq!(
        id(cost(0.0, ClassWeights::Equal)),
        "MATLAB:validators:mustBePositive"
    );
    let width = SvmdaOptions {
        machine: MachineOptions {
            kernel_scale: Some(-1.0),
            ..base().machine
        },
        ..base()
    };
    assert_eq!(id(width), "patworks:classification:KernelScale");

    let of = |x: &Mat, y: &Labels| mismatch(Svmda::fit(x, y, &base())).0;
    let two = Mat::new(2, 1, vec![1.0, 2.0]).unwrap();
    let ones = Labels::Numeric(vec![1.0, 1.0]);
    assert_eq!(of(&two, &ones), "patworks:classification:Classes");
    let gap = Labels::Numeric(vec![1.0, f64::NAN]);
    assert_eq!(of(&two, &gap), "patworks:classification:InvalidLabels");
    let gap = Mat::new(2, 1, vec![1.0, f64::NAN]).unwrap();
    assert_eq!(
        of(&gap, &text(["a", "b"])),
        "MATLAB:validators:mustBeFinite"
    );
    let model = Svmda::fit(&two, &text(["a", "b"]), &base()).unwrap();
    let wide = model.diagnose(&Mat::zeros(2, 2)).unwrap_err();
    assert_eq!(wide.id, "patworks:estimator:FeatureMismatch");
    let far = Mat::new(1, 1, vec![1e308]).unwrap();
    let steep = Mat::new(2, 1, vec![1e-9, 2e-9]).unwrap();
    let steep = Svmda::fit(&steep, &text(["a", "b"]), &base()).unwrap();
    let far = steep.diagnose(&far).unwrap_err();
    assert_eq!(far.id, "patworks:classification:NumericalRange");

    // A kernel beyond the range of a double, with either solver.
    let huge = Mat::new(4, 1, vec![-2e200, -1e200, 1e200, 2e200]).unwrap();
    let y = text(["a", "a", "b", "b"]);
    for (solver, expect) in [
        (SolverChoice::Platt, "patworks:classification:KernelRange"),
        (SolverChoice::Wss2, "patworks:classification:NumericalRange"),
    ] {
        let options = SvmdaOptions {
            solver,
            machine: MachineOptions {
                scale: false,
                max_iterations: 100,
                ..base().machine
            },
            ..base()
        };
        assert_eq!(mismatch(Svmda::fit(&huge, &y, &options)).0, expect);
    }
}

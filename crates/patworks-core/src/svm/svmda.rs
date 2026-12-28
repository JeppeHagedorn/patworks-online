//! `patworks.classification.SVMDA`: support vector classification (Cortes and
//! Vapnik 1995; the nu form of Schölkopf et al. 2000).
//!
//! One machine is trained for each pair of classes, on the rows of the two:
//! `f(x) = K(x, support) b + bias`, above 0 on the side of the first. A row
//! gets a vote from every machine, and the class with the most votes; equal
//! votes are decided by the margins, each bounded to `f / (1 + |f|)`
//! ([`Svmda::diagnose`]).
//!
//! ```text
//! c:  minimise 0.5 a'Qa - sum(a),  0 <= a <= C weight(class),  y'a = 0
//! nu: minimise 0.5 a'Qa,  0 <= a <= 1,  sum(a) = nu n / 2 in each class,
//!     the function then divided by the margin (Chang and Lin 2011)
//! ```
//!
//! Probabilities (`Probability=true`) come from Platt's (1999) sigmoid of
//! each machine ([`platt_sigmoid`]: Lin, Lin and Weng 2007), fitted to decision
//! values of rows that the machine was not trained on, and are combined over
//! the pairs by [`pairwise_coupling`] (Wu, Lin and Weng 2004, method 2).
//!
//! Random numbers: only the inner folds of the probabilities
//! ([`probability_folds`]). PATworks draws those of pair `t` from substream
//! `t` of `RandStream('mrg32k3a', 'Seed', s)`; this port has no MRG32k3a and
//! draws them pair after pair from one `mt19937ar` stream, so the same seed
//! gives other folds than MATLAB, made in the same way.

use super::platt::{self, PlattSettings};
use super::smo::{self, Formulation, Problem, SmoSettings};
use super::{Convergence, Inputs, MachineOptions};
use crate::class_metrics::Labels;
use crate::discriminant::{check_finite, check_width, native_class_labels};
use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::permutation::randperm;
use crate::preprocess::portable::Stage;
use crate::regressors::kernel::{kernel_matrix_svm, KernelKind, KernelSpec};
use crate::regressors::linalg::at_v;

/// What a wrong side of the margin costs in each class: `BoxConstraint` times
/// this.
#[derive(Clone, Debug, PartialEq)]
pub enum ClassWeights {
    Equal,
    /// `n / (K n_k)`: a class with few rows counts as much as one with many.
    Balanced,
    /// One per class, in sorted order.
    Each(Vec<f64>),
}

/// What limits the multipliers.
#[derive(Clone, Debug, PartialEq)]
pub enum Penalty {
    /// `Type="c"`: the price C of an error.
    Cost {
        box_constraint: f64,
        weights: ClassWeights,
    },
    /// `Type="nu"`, in (0, 1]: at most this share of the rows of a pair on the
    /// wrong side of the margin, at least this share support vectors, where
    /// there is a margin ([`PairMachine::margin_found`]).
    Nu(f64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SolverChoice {
    /// Platt's for [`Penalty::Cost`], the general one for [`Penalty::Nu`].
    Auto,
    Platt,
    Wss2,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SvmdaOptions {
    pub penalty: Penalty,
    pub solver: SolverChoice,
    /// Fit probabilities too, their inner folds drawn from this seed.
    pub probability: Option<u32>,
    pub machine: MachineOptions,
}

impl Default for SvmdaOptions {
    fn default() -> Self {
        SvmdaOptions {
            penalty: Penalty::Cost {
                box_constraint: 1.0,
                weights: ClassWeights::Equal,
            },
            solver: SolverChoice::Auto,
            probability: None,
            machine: MachineOptions {
                kernel: KernelKind::Linear,
                ..MachineOptions::default()
            },
        }
    }
}

/// The machine between two classes.
#[derive(Clone, Debug)]
pub struct PairMachine {
    /// The places of the two classes; `f` is above 0 for the first.
    pub classes: (usize, usize),
    /// Calibration rows with a multiplier above 0, that multiplier times +1
    /// (first class) or -1 (second), and its upper bound.
    pub support: Vec<usize>,
    pub coefficients: Vec<f64>,
    pub upper_bounds: Vec<f64>,
    pub bias: f64,
    /// Linear kernel only: weights and intercept in original units.
    pub linear: Option<(Vec<f64>, f64)>,
    /// `P(first | first or second) = 1 / (1 + exp(a f + b))`.
    pub sigmoid: Option<(f64, f64)>,
    pub convergence: Convergence,
    /// `|y' a|`.
    pub equality_residual: f64,
    /// What Platt's solver knows beside: primal objective, duality gap, sweeps.
    pub primal: Option<(f64, f64, usize)>,
    /// [`Penalty::Nu`]: the margin that the solution was divided by.
    pub margin: Option<f64>,
    /// [`Penalty::Nu`]: the margin as the solver found it. Where the classes
    /// overlap more than nu allows, the best function is 0 and so is its margin:
    /// what is found then is of the size of the tolerance or not above 0 (where
    /// `margin` is 1), and the machine says nothing of the classes.
    pub margin_found: Option<f64>,
    /// The support rows, standardised.
    support_vectors: Mat,
}

#[derive(Clone, Debug)]
pub struct Svmda {
    pub inputs: Inputs,
    /// The sorted classes.
    pub classes: Labels,
    /// The weight of each class (1 with [`Penalty::Nu`]).
    pub weights: Vec<f64>,
    /// (1, 2), (1, 3), ..., (2, 3), ...
    pub machines: Vec<PairMachine>,
}

/// What the machines say of rows (`diagnostics`), every matrix one row each.
#[derive(Clone, Debug)]
pub struct Verdict {
    /// The place of the predicted class.
    pub labels: Vec<usize>,
    /// Votes plus the tie-break, rows x classes: PATworks' `decisionFunction`.
    pub scores: Mat,
    pub votes: Mat,
    /// `f` of every machine, rows x pairs.
    pub margins: Mat,
    /// Rows x classes, of a model fitted with them.
    pub probabilities: Option<Mat>,
}

fn class_error(name: &'static str, text: impl Into<String>) -> Error {
    Error::new(name, text)
}

/// A machine as a solver leaves it, on the rows it was trained on.
struct Binary {
    alpha: Vec<f64>,
    bias: f64,
    upper: Vec<f64>,
    convergence: Convergence,
    equality_residual: f64,
    primal: Option<(f64, f64, usize)>,
    margin: Option<f64>,
    margin_found: Option<f64>,
}

/// What every machine of a fit has in common.
struct Trainer {
    kernel: KernelSpec,
    tolerance: f64,
    max_iterations: usize,
    cache_size_mb: f64,
    /// `None`: a cost per row. (Lowered for an inner fold that cannot have it.)
    nu: Option<f64>,
    platt: bool,
}

/// The kernel memory of each of the three places that hold kernel values in
/// PATworks (`CacheSizeMB / (3 * Concurrency)`, one pair at a time here).
const SHARE: f64 = 3.0;

impl Trainer {
    fn fit(&self, x: &Mat, y: &[f64], cost: &[f64]) -> Result<Binary> {
        if self.platt {
            self.by_platt(x, y, cost)
        } else {
            self.by_wss2(x, y, cost)
        }
    }

    /// `svmBinaryFit.m`.
    fn by_platt(&self, x: &Mat, y: &[f64], cost: &[f64]) -> Result<Binary> {
        let settings = PlattSettings {
            kernel: self.kernel,
            tolerance: self.tolerance,
            max_iterations: self.max_iterations,
            cache_size_mb: self.cache_size_mb,
        };
        let m = platt::fit(x, y, cost, &settings)?;
        let at_bound = |a: f64, c: f64| a > 0.0 && a >= c - platt::slack(c);
        Ok(Binary {
            convergence: Convergence {
                converged: m.converged,
                kkt_residual: m.kkt_residual,
                iterations: m.iterations,
                stop_reason: m.stop_reason,
                dual_objective: m.dual_objective,
                support_vectors: m.alpha.iter().filter(|a| **a > 0.0).count(),
                bounded: (0..y.len())
                    .filter(|&i| at_bound(m.alpha[i], cost[i]))
                    .count(),
                kernel_cache_bytes: m.kernel_cache_bytes,
            },
            alpha: m.alpha,
            bias: m.bias,
            upper: cost.to_vec(),
            equality_residual: m.equality_residual,
            primal: Some((m.primal_objective, m.duality_gap, m.sweeps)),
            margin: None,
            margin_found: None,
        })
    }

    /// `svcDualFit.m`.
    fn by_wss2(&self, x: &Mat, y: &[f64], cost: &[f64]) -> Result<Binary> {
        let n = y.len();
        let (formulation, bound, linear, start) = match self.nu {
            None => (
                Formulation::Standard,
                cost.to_vec(),
                vec![-1.0; n],
                vec![0.0; n],
            ),
            Some(nu) => {
                let mut left = [nu * n as f64 / 2.0; 2];
                let start = y.iter().map(|side| {
                    let rest = &mut left[usize::from(*side < 0.0)];
                    let a = rest.min(1.0);
                    *rest -= a;
                    a
                });
                let start = start.collect();
                (Formulation::Nu, vec![1.0; n], vec![0.0; n], start)
            }
        };
        let index: Vec<usize> = (0..n).collect();
        let problem = Problem {
            x,
            index: &index,
            y,
            p: &linear,
            bound: &bound,
        };
        let settings = SmoSettings {
            kernel: self.kernel,
            tolerance: self.tolerance,
            max_iterations: self.max_iterations,
            cache_size_mb: self.cache_size_mb,
            formulation,
        };
        let solution = smo::solve(&problem, &start, &settings);
        let bounded = (0..n)
            .filter(|&i| solution.alpha[i] > 0.0 && solution.alpha[i] >= bound[i])
            .count();
        // The function of the nu form has the margin r; divided by it, 1.
        let margin = self.nu.map(|_| match solution.r {
            Some(r) if r.is_finite() && r > 0.0 => r,
            _ => 1.0,
        });
        let r = margin.unwrap_or(1.0);
        let alpha: Vec<f64> = solution.alpha.iter().map(|a| a / r).collect();
        let bias = -solution.rho / r;
        let support = alpha.iter().filter(|a| **a > 0.0).count();
        let mut convergence = Convergence::of(&solution, support, bounded);
        convergence.dual_objective /= r * r;
        // (the objective too, as in SVR: a kernel beyond the range of a double
        // can leave the start as it was)
        let results = [&bias, &convergence.dual_objective];
        if !alpha.iter().chain(results).all(|v| v.is_finite()) {
            return Err(class_error(
                "patworks:classification:NumericalRange",
                "SVM arithmetic exceeded numeric range; rescale inputs or costs.",
            ));
        }
        Ok(Binary {
            equality_residual: dot(y, &alpha).abs(),
            upper: bound.iter().map(|b| b / r).collect(),
            alpha,
            bias,
            convergence,
            primal: None,
            margin,
            margin_found: self.nu.and(solution.r),
        })
    }

    /// `crossValidatedDecision`: `f` of every row from a machine trained on
    /// the other folds.
    fn held_out(&self, x: &Mat, y: &[f64], cost: &[f64], folds: &[usize]) -> Result<Vec<f64>> {
        let mut decision = vec![0.0; y.len()];
        for fold in 0..folds.iter().max().map_or(0, |last| last + 1) {
            let (held, kept): (Vec<usize>, Vec<usize>) =
                (0..y.len()).partition(|&i| folds[i] == fold);
            if held.is_empty() {
                continue;
            }
            let of = |values: &[f64]| kept.iter().map(|&i| values[i]).collect::<Vec<f64>>();
            let labels = of(y);
            let positives = labels.iter().filter(|v| **v > 0.0).count();
            let negatives = labels.len() - positives;
            if positives == 0 || negatives == 0 {
                // One class is left to train on: LIBSVM's convention.
                let value = if positives == 0 { -1.0 } else { 1.0 };
                held.iter().for_each(|&i| decision[i] = value);
                continue;
            }
            let inner = Trainer {
                nu: self.nu.map(|nu| nu.min(most_nu(positives, negatives))),
                ..*self
            };
            let machine = inner.fit(&x.select_rows(&kept), &labels, &of(cost))?;
            let support: Vec<usize> = (0..kept.len())
                .filter(|&i| machine.alpha[i] > 0.0)
                .collect();
            let rows: Vec<usize> = support.iter().map(|&i| kept[i]).collect();
            let coefficients: Vec<f64> = support
                .iter()
                .map(|&i| machine.alpha[i] * labels[i])
                .collect();
            let k = kernel_matrix_svm(&x.select_rows(&held), &x.select_rows(&rows), &self.kernel);
            if !k.is_finite() {
                return Err(class_error(
                    "patworks:classification:KernelRange",
                    "Kernel arithmetic exceeded numeric range; rescale predictors.",
                ));
            }
            for (row, &i) in held.iter().enumerate() {
                decision[i] = dot(k.row(row), &coefficients) + machine.bias;
            }
        }
        if !decision.iter().all(|v| v.is_finite()) {
            return Err(class_error(
                "patworks:classification:NumericalRange",
                "SVM arithmetic exceeded numeric range; rescale inputs or costs.",
            ));
        }
        Ok(decision)
    }
}

/// The largest nu that two classes of these sizes allow.
fn most_nu(first: usize, second: usize) -> f64 {
    2.0 * first.min(second) as f64 / (first + second) as f64
}

/// The labels at `places` as they are written, for a message.
fn named(classes: &Labels, places: &[usize]) -> String {
    let list = classes.select(places).to_json().to_json();
    list[1..list.len() - 1].replace(',', ", ")
}

/// The price of each class: `BoxConstraint` times its weight, and the weights.
fn costs(
    box_constraint: f64,
    weights: &ClassWeights,
    classes: &Labels,
    sizes: &[usize],
) -> Result<(Vec<f64>, Vec<f64>)> {
    const ID: &str = "patworks:classification:ClassWeights";
    let count = sizes.len();
    let weights = match weights {
        ClassWeights::Equal => vec![1.0; count],
        ClassWeights::Balanced => {
            let n = sizes.iter().sum::<usize>() as f64;
            sizes.iter().map(|m| n / (count * m) as f64).collect()
        }
        ClassWeights::Each(given) if given.len() == count => given.clone(),
        ClassWeights::Each(given) => {
            let all: Vec<usize> = (0..count.min(20)).collect();
            return Err(class_error(
                ID,
                format!(
                    "ClassWeights has {} values for {count} classes: supply one positive weight per observed class, in the order {}{}.",
                    given.len(),
                    named(classes, &all),
                    if count > all.len() { ", ..." } else { "" },
                ),
            ));
        }
    };
    let cost: Vec<f64> = weights.iter().map(|w| box_constraint * w).collect();
    if !cost.iter().all(|c| c.is_finite()) {
        return Err(class_error(
            ID,
            "Weighted box constraints must remain finite.",
        ));
    }
    Ok((weights, cost))
}

impl SvmdaOptions {
    fn check(&self) -> Result<()> {
        self.machine.check("patworks:classification:KernelScale")?;
        let positive = |v: f64| v.is_finite() && v > 0.0;
        match &self.penalty {
            Penalty::Cost {
                box_constraint,
                weights,
            } => {
                if !positive(*box_constraint) {
                    return Err(class_error(
                        "MATLAB:validators:mustBePositive",
                        "BoxConstraint must be a positive finite number.",
                    ));
                }
                if matches!(weights, ClassWeights::Each(w) if w.is_empty() || !w.iter().all(|v| positive(*v)))
                {
                    return Err(class_error(
                        "patworks:classification:ClassWeights",
                        "ClassWeights must be empty, positive class weights or \"balanced\".",
                    ));
                }
            }
            Penalty::Nu(nu) => {
                if !(*nu > 0.0 && *nu <= 1.0) {
                    return Err(class_error(
                        "MATLAB:validators:mustBePositive",
                        "Nu must be above 0 and at most 1.",
                    ));
                }
                if self.solver == SolverChoice::Platt {
                    return Err(class_error(
                        "patworks:classification:Solver",
                        "Type=\"nu\" needs Solver=\"wss2\" (or \"auto\").",
                    ));
                }
            }
        }
        Ok(())
    }
}

impl Svmda {
    pub fn fit(x: &Mat, labels: &Labels, options: &SvmdaOptions) -> Result<Svmda> {
        options.check()?;
        check_finite(x)?;
        let (classes, codes) = native_class_labels(labels, x.rows)?;
        let count = classes.len();
        if count < 2 {
            return Err(class_error(
                "patworks:classification:Classes",
                "SVMDA needs at least two observed classes.",
            ));
        }
        let mut sizes = vec![0; count];
        codes.iter().for_each(|&k| sizes[k] += 1);
        let pairs: Vec<(usize, usize)> = pairs(count).collect();
        let (weights, cost, nu) = match &options.penalty {
            Penalty::Cost {
                box_constraint,
                weights,
            } => {
                let (weights, cost) = costs(*box_constraint, weights, &classes, &sizes)?;
                (weights, cost, None)
            }
            Penalty::Nu(nu) => (vec![1.0; count], vec![1.0; count], Some(*nu)),
        };
        for &(i, j) in &pairs {
            let limit = most_nu(sizes[i], sizes[j]);
            if nu.is_some_and(|nu| nu > limit) {
                return Err(class_error(
                    "patworks:classification:InfeasibleNu",
                    format!(
                        "Nu={} is infeasible for the classes {} ({} and {} rows): it must be at most 2*min(n1,n2)/(n1+n2) = {limit:.4}.",
                        nu.unwrap_or(limit),
                        named(&classes, &[i, j]).replace(", ", " and "),
                        sizes[i],
                        sizes[j],
                    ),
                ));
            }
        }
        let (inputs, rows) = Inputs::learn(x, &options.machine);
        let trainer = Trainer {
            kernel: inputs.kernel,
            tolerance: options.machine.tolerance,
            max_iterations: options.machine.max_iterations,
            cache_size_mb: options.machine.cache_size_mb / SHARE,
            nu,
            platt: nu.is_none() && options.solver != SolverChoice::Wss2,
        };
        let folds = options
            .probability
            .map(|seed| probability_folds(&codes, &pairs, seed));
        let machines = pairs
            .iter()
            .enumerate()
            .map(|(t, &pair)| {
                let places: Vec<usize> = (0..x.rows)
                    .filter(|&i| codes[i] == pair.0 || codes[i] == pair.1)
                    .collect();
                let of_pair = rows.select_rows(&places);
                let side = |&i: &usize| if codes[i] == pair.0 { 1.0 } else { -1.0 };
                let y: Vec<f64> = places.iter().map(side).collect();
                let bounds: Vec<f64> = places.iter().map(|&i| cost[codes[i]]).collect();
                let machine = trainer.fit(&of_pair, &y, &bounds)?;
                let sigmoid = match &folds {
                    None => None,
                    Some(folds) => {
                        let decision = trainer.held_out(&of_pair, &y, &bounds, &folds[t])?;
                        Some(platt_sigmoid(&decision, &y))
                    }
                };
                Ok(PairMachine::of(
                    pair, machine, sigmoid, &places, &of_pair, &y, &inputs,
                ))
            })
            .collect::<Result<_>>()?;
        Ok(Svmda {
            inputs,
            classes,
            weights,
            machines,
        })
    }

    /// Whether every machine reached the tolerance.
    pub fn converged(&self) -> bool {
        self.machines.iter().all(|m| m.convergence.converged)
    }

    /// The model as stages of an exported program: the decision value of each
    /// machine, and the votes. A row that supports several machines is there
    /// once. (Without the probabilities, as in PATworks.)
    pub fn portable(&self) -> Result<Vec<Stage>> {
        let machines = self.machines.iter();
        let bias: Vec<f64> = machines.clone().map(|m| m.bias).collect();
        let linear: Option<Vec<&[f64]>> = machines
            .map(|m| m.linear.as_ref().map(|(weight, _)| &weight[..]))
            .collect();
        let mut stages = if let Some(weights) = linear {
            // The weights are those of the rows as they are.
            let scaling = Stage::Scale {
                center: self.inputs.x_mean.clone(),
                scale: vec![1.0; self.inputs.x_mean.len()],
            };
            let machines = Stage::Linear {
                gain: vec![1.0; bias.len()],
                coef: weights.concat(),
                bias,
            };
            vec![scaling.checked()?, machines.checked()?]
        } else {
            let mut rows: Vec<usize> = Vec::new();
            let mut centers = Vec::new();
            for machine in &self.machines {
                for (k, row) in machine.support.iter().enumerate() {
                    if !rows.contains(row) {
                        rows.push(*row);
                        centers.extend_from_slice(machine.support_vectors.row(k));
                    }
                }
            }
            let mut coef = Vec::with_capacity(rows.len() * bias.len());
            for machine in &self.machines {
                coef.extend(rows.iter().map(|row| {
                    let place = machine.support.iter().position(|own| own == row);
                    place.map_or(0.0, |k| machine.coefficients[k])
                }));
            }
            let centers = Mat::new(rows.len(), self.inputs.x_mean.len(), centers)?;
            self.inputs.portable(&centers, coef, bias).stages()?
        };
        stages.push(Stage::Votes(self.classes.len()));
        Ok(stages)
    }

    /// Margins, votes, scores, labels and probabilities of rows.
    pub fn diagnose(&self, x: &Mat) -> Result<Verdict> {
        check_width(x, self.inputs.x_mean.len())?;
        check_finite(x)?;
        let (n, pairs, count) = (x.rows, self.machines.len(), self.classes.len());
        // (the linear machines have weights for the rows as they are)
        let linear = self.inputs.kernel.kind == KernelKind::Linear;
        let z = if linear {
            Mat::zeros(0, x.cols)
        } else {
            self.inputs.seen(x)
        };
        let mut margins = Mat::zeros(n, pairs);
        for (t, machine) in self.machines.iter().enumerate() {
            let values: Vec<f64> = match &machine.linear {
                Some((weight, _)) => (0..n)
                    .map(|i| {
                        let centred = x.row(i).iter().zip(&self.inputs.x_mean);
                        let terms = centred.zip(weight).map(|((v, m), w)| (v - m) * w);
                        terms.sum::<f64>() + machine.bias
                    })
                    .collect(),
                None => self.inputs.expand(
                    &z,
                    &machine.support_vectors,
                    &machine.coefficients,
                    machine.bias,
                ),
            };
            for (i, value) in values.into_iter().enumerate() {
                margins.data[i * pairs + t] = value;
            }
        }
        if !margins.is_finite() {
            return Err(class_error(
                "patworks:classification:NumericalRange",
                "Prediction exceeded numeric range; rescale predictors.",
            ));
        }
        let (votes, scores, labels) = vote(&margins, count);
        let sigmoids: Option<Vec<(f64, f64)>> = self.machines.iter().map(|m| m.sigmoid).collect();
        let probabilities = sigmoids.map(|sigmoids| {
            let mut each = margins.clone();
            for i in 0..n {
                for (v, (a, b)) in each.row_mut(i).iter_mut().zip(&sigmoids) {
                    *v = platt_probability(*v, *a, *b);
                }
            }
            pairwise_coupling(&each, count)
        });
        Ok(Verdict {
            labels,
            scores,
            votes,
            margins,
            probabilities,
        })
    }
}

impl PairMachine {
    /// Of the rows `places` of the calibration, `x` as the machine sees them.
    fn of(
        classes: (usize, usize),
        machine: Binary,
        sigmoid: Option<(f64, f64)>,
        places: &[usize],
        x: &Mat,
        y: &[f64],
        inputs: &Inputs,
    ) -> PairMachine {
        let signed: Vec<f64> = machine.alpha.iter().zip(y).map(|(a, y)| a * y).collect();
        let support: Vec<usize> = (0..y.len()).filter(|&i| machine.alpha[i] > 0.0).collect();
        let linear = (inputs.kernel.kind == KernelKind::Linear).then(|| {
            let weight: Vec<f64> = at_v(x, &signed)
                .iter()
                .zip(&inputs.x_scale)
                .map(|(w, s)| w / s)
                .collect();
            let intercept = machine.bias - dot(&inputs.x_mean, &weight);
            (weight, intercept)
        });
        PairMachine {
            classes,
            coefficients: support.iter().map(|&i| signed[i]).collect(),
            upper_bounds: support.iter().map(|&i| machine.upper[i]).collect(),
            support_vectors: if linear.is_some() {
                Mat::zeros(0, x.cols)
            } else {
                x.select_rows(&support)
            },
            support: support.iter().map(|&i| places[i]).collect(),
            bias: machine.bias,
            linear,
            sigmoid,
            convergence: machine.convergence,
            equality_residual: machine.equality_residual,
            primal: machine.primal,
            margin: machine.margin,
            margin_found: machine.margin_found,
        }
    }
}

/// The votes of the machines between `count` classes, in the order (1, 2),
/// (1, 3), ..., from their decision values (one row each): the votes, the
/// scores (rows x classes) and the place of the class with the highest. A
/// value of 0 is a vote for the first of the two. The tie-break is below 1/3
/// in size, so it decides between equal votes alone.
pub fn vote(margins: &Mat, count: usize) -> (Mat, Mat, Vec<usize>) {
    let n = margins.rows;
    let (mut votes, mut scores) = (Mat::zeros(n, count), Mat::zeros(n, count));
    let mut labels = Vec::with_capacity(n);
    for i in 0..n {
        let (of, tie) = (votes.row_mut(i), scores.row_mut(i));
        for ((first, second), f) in pairs(count).zip(margins.row(i)) {
            of[if *f >= 0.0 { first } else { second }] += 1.0;
            let bounded = f / (1.0 + f.abs());
            tie[first] += bounded;
            tie[second] -= bounded;
        }
        for (score, votes) in tie.iter_mut().zip(of.iter()) {
            *score = votes + *score / (3.0 * margins.cols.max(1) as f64);
        }
        let best = super::largest(tie.iter().copied().enumerate());
        labels.push(best.map_or(0, |(place, _)| place));
    }
    (votes, scores, labels)
}

/// (1, 2), (1, 3), ..., (2, 3), ... of `count` classes, by their places.
fn pairs(count: usize) -> impl Iterator<Item = (usize, usize)> {
    (0..count).flat_map(move |i| (i + 1..count).map(move |j| (i, j)))
}

/// `probabilityFolds`: for each pair of classes the inner fold of each of its
/// rows (in the order of the data), at most five: the rows of either class are
/// shuffled and dealt out in turn, so that each fold has its share of both.
pub fn probability_folds(codes: &[usize], pairs: &[(usize, usize)], seed: u32) -> Vec<Vec<usize>> {
    let mut stream = Mt19937::matlab(seed);
    let of_pair = |&(first, second): &(usize, usize)| {
        let sides: Vec<usize> = codes
            .iter()
            .copied()
            .filter(|&k| k == first || k == second)
            .collect();
        let count = sides.len().min(5);
        let mut folds = vec![0; sides.len()];
        let mut dealt = 0;
        for side in [first, second] {
            let members: Vec<usize> = (0..sides.len()).filter(|&i| sides[i] == side).collect();
            for place in randperm(&mut stream, members.len()) {
                folds[members[place]] = dealt % count;
                dealt += 1;
            }
        }
        folds
    };
    pairs.iter().map(of_pair).collect()
}

/// `1 / (1 + exp(a f + b))` without overflow (`plattProbability.m`).
pub fn platt_probability(f: f64, a: f64, b: f64) -> f64 {
    let t = f * a + b;
    if t >= 0.0 {
        let e = (-t).exp();
        e / (1.0 + e)
    } else {
        1.0 / (1.0 + t.exp())
    }
}

/// `plattSigmoidFit.m`: `(a, b)` of Platt's sigmoid for decision values and
/// labels +1 or -1: the maximum likelihood for the targets
/// `(n+ + 1) / (n+ + 2)` and `1 / (n- + 2)`, by the Newton method with
/// backtracking of Lin, Lin and Weng (2007), until both parts of the gradient
/// are below 1e-5.
pub fn platt_sigmoid(decision: &[f64], labels: &[f64]) -> (f64, f64) {
    let positives = labels.iter().filter(|y| **y > 0.0).count() as f64;
    let negatives = labels.len() as f64 - positives;
    let (high, low) = (
        (positives + 1.0) / (positives + 2.0),
        1.0 / (negatives + 2.0),
    );
    let rows: Vec<(f64, f64)> = decision
        .iter()
        .zip(labels)
        .map(|(f, y)| (*f, if *y > 0.0 { high } else { low }))
        .collect();
    let loss = |a: f64, b: f64| -> f64 {
        rows.iter()
            .map(|(f, target)| {
                let t = f * a + b;
                if t >= 0.0 {
                    target * t + (-t).exp().ln_1p()
                } else {
                    (target - 1.0) * t + t.exp().ln_1p()
                }
            })
            .sum()
    };
    const RIDGE: f64 = 1e-12;
    let (mut a, mut b) = (0.0, ((negatives + 1.0) / (positives + 1.0)).ln());
    let mut value = loss(a, b);
    for _ in 0..100 {
        let (mut h11, mut h22, mut h21, mut g1, mut g2) = (RIDGE, RIDGE, 0.0, 0.0, 0.0);
        for (f, target) in &rows {
            let p = platt_probability(*f, a, b);
            let q = platt_probability(-*f, a, -b);
            let d = p * q;
            h11 += f * f * d;
            h22 += d;
            h21 += f * d;
            g1 += f * (target - p);
            g2 += target - p;
        }
        if g1.abs() < 1e-5 && g2.abs() < 1e-5 {
            break;
        }
        let determinant = h11 * h22 - h21 * h21;
        let da = -(h22 * g1 - h21 * g2) / determinant;
        let db = -(h11 * g2 - h21 * g1) / determinant;
        let slope = g1 * da + g2 * db;
        let mut step = 1.0;
        let taken = loop {
            if !(step >= 1e-10) {
                break false;
            }
            let (next_a, next_b) = (a + step * da, b + step * db);
            let next = loss(next_a, next_b);
            if next < value + 1e-4 * step * slope {
                (a, b, value) = (next_a, next_b, next);
                break true;
            }
            step /= 2.0;
        };
        if !taken {
            break;
        }
    }
    (a, b)
}

/// `pairwiseCoupling.m`: the probabilities of `count` classes (columns) from
/// those of each pair, `P(first | first or second)` in the order (1, 2),
/// (1, 3), ..., one row each. For two classes that of the pair itself; for more
/// the `p` that minimises `sum over i, j of (r(j,i) p(i) - r(i,j) p(j))^2` with
/// `sum(p) = 1` (Wu, Lin and Weng 2004, method 2), by their iteration, which
/// ends when all conditions hold to `0.005 / count`.
pub fn pairwise_coupling(pairwise: &Mat, count: usize) -> Mat {
    let mut out = Mat::zeros(pairwise.rows, count);
    for i in 0..pairwise.rows {
        let mut r = Mat::zeros(count, count);
        let given = pairwise.row(i).iter().map(|v| v.clamp(1e-7, 1.0 - 1e-7));
        for ((first, second), v) in pairs(count).zip(given) {
            r.data[first * count + second] = v;
            r.data[second * count + first] = 1.0 - v;
        }
        if count == 2 {
            let v = r.data[1];
            out.row_mut(i).copy_from_slice(&[v, 1.0 - v]);
            continue;
        }
        let q = Mat {
            rows: count,
            cols: count,
            data: (0..count * count)
                .map(|at| {
                    let (s, t) = (at / count, at % count);
                    if s == t {
                        (0..count).map(|j| r.get(j, t) * r.get(j, t)).sum()
                    } else {
                        -(r.get(t, s) * r.get(s, t))
                    }
                })
                .collect(),
        };
        let p = out.row_mut(i);
        p.fill(1.0 / count as f64);
        for _ in 0..count.max(100) {
            let mut qp: Vec<f64> = (0..count).map(|s| dot(q.row(s), p)).collect();
            let mut pqp = dot(p, &qp);
            if qp.iter().all(|v| (v - pqp).abs() < 0.005 / count as f64) {
                break;
            }
            for t in 0..count {
                let own = q.get(t, t);
                let change = (pqp - qp[t]) / own;
                let whole = 1.0 + change;
                p[t] += change;
                pqp = (pqp + change * (change * own + 2.0 * qp[t])) / (whole * whole);
                for s in 0..count {
                    qp[s] = (qp[s] + change * q.get(s, t)) / whole;
                    p[s] /= whole;
                }
            }
        }
    }
    out
}

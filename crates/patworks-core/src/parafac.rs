//! `patworks.multiway.PARAFAC`: an array of three or more modes as a sum of
//! `R` components, each the product of one profile per mode (Harshman 1970;
//! Carroll and Chang 1970), by alternating least squares.
//!
//! From the leading singular vectors of every unfolding, or from seeded normal
//! draws, each sweep solves the modes one after the other, the samples last,
//! by least squares with the others fixed: `X_(k) K inv(G)` with the
//! Khatri-Rao product `K` of the other factors and its Gram matrix `G`, or
//! `X_(k) pinv(K')` where `G` is near singular (rcond 1e-12). The sweeps end
//! when the sum of squared residuals changes by at most `tolerance` of itself.
//! The profiles of every mode but the samples then get unit length and a
//! positive largest entry, the scores are the least-squares amounts on them,
//! and the components stand in descending size of the scores.
//!
//! With gaps (`missing_x_em`) every sweep ends by writing the model into them
//! (single imputation, Tomasi and Bro 2005); only observed cells count in the
//! residuals. PATworks imposes no constraints (nonnegativity), nor does this.
//!
//! **Differences.** `rcond` is exact here, LAPACK's estimate in MATLAB.
//! `randn` is Marsaglia's polar method on the same `mt19937ar` stream
//! ([`crate::augment::RandomState`]): another start than MATLAB's for the same
//! seed. `core_consistency` (Bro and Kiers 2003) is not in PATworks.

use crate::augment::RandomState;
use crate::error::{Error, Result};
use crate::matrix::{norm, Mat};
use crate::regressors::linalg::{guarded_inverse, matmul, mul_bt, pinv, transpose};
use crate::sort::order_by_f64_keys;
use crate::tensor::{
    centered, contract, fold_mode, khatri_rao_rows, leading_left, others, settled, sizes_text,
    sum_of_squares, unfold_all, Ended, Gapped, Prepared, TensorModel,
};

#[derive(Clone, Debug, PartialEq)]
pub struct ParafacOptions {
    pub num_components: usize,
    /// Which mode the samples are, from 1.
    pub sample_mode: usize,
    /// Subtract the mean sample first.
    pub center: bool,
    /// Start from normal draws of `seed` and not from singular vectors.
    pub random_start: bool,
    pub seed: u32,
    pub max_iterations: usize,
    pub tolerance: f64,
    /// Fill gaps (NaN) during the fit; without it they are an error.
    pub missing_x_em: bool,
}

impl Default for ParafacOptions {
    fn default() -> Self {
        Self {
            num_components: 2,
            sample_mode: 1,
            center: false,
            random_start: false,
            seed: 2300,
            max_iterations: 200,
            tolerance: 1e-8,
            missing_x_em: false,
        }
    }
}

/// `fit(PARAFAC(...), X)` of an array in C order.
pub fn fit_parafac(data: &[f64], shape: &[usize], options: &ParafacOptions) -> Result<TensorModel> {
    if options.missing_x_em && data.iter().any(|v| v.is_nan()) {
        fit_with_gaps(data, shape, options)
    } else {
        fit_complete(data, shape, options)
    }
}

fn check_rank(options: &ParafacOptions, sizes: &[usize], sample_mode: usize) -> Result<()> {
    let rank = options.num_components;
    let smallest = sizes.iter().copied().min().unwrap_or(0);
    let limit = if rank > smallest {
        format!(
            "this array of {} allows at most {smallest}, its smallest size",
            sizes_text(sizes)
        )
    } else if options.center && rank >= sizes[sample_mode] {
        format!(
            "with center: true they must be fewer than the {} samples",
            sizes[sample_mode]
        )
    } else {
        return Ok(());
    };
    Err(Error::new(
        "patworks:multiway:Ranks",
        format!("numComponents is {rank}, but {limit}."),
    ))
}

fn not_finite() -> Error {
    Error::new(
        "patworks:multiway:TensorNumerics",
        "The profiles grew beyond what numbers can hold; ask for fewer components.",
    )
}

/// The factors on their way, with their Gram matrices.
struct Als {
    factors: Vec<Mat>,
    grams: Vec<Mat>,
    sample_mode: usize,
    /// The modes in the order of a sweep: the samples last.
    order: Vec<usize>,
}

/// What a sweep leaves of its last solution, the one for the samples.
struct Sweep {
    /// The Khatri-Rao product of the other modes, one row per component.
    basis_rows: Mat,
    /// The unfolded data times it, and its Gram matrix.
    products: Mat,
    gram: Mat,
}

impl Als {
    fn start(options: &ParafacOptions, unfolded: &[Mat], sample_mode: usize) -> Result<Self> {
        let rank = options.num_components;
        let mut stream = RandomState::new(options.seed);
        let mut factors = Vec::with_capacity(unfolded.len());
        for x in unfolded {
            factors.push(if options.random_start {
                // randn(stream, size, rank): column by column.
                let columns = (0..rank)
                    .map(|_| stream.normal(0.0, 1.0, x.rows))
                    .collect::<Result<Vec<_>>>()?;
                Mat::from_columns(x.rows, &columns)
            } else {
                leading_left(x, rank).ok_or_else(not_finite)? // (every size is at least the rank)
            });
        }
        let mut order = others(sample_mode, unfolded.len());
        order.push(sample_mode);
        Ok(Self {
            grams: factors.iter().map(gram_of).collect(),
            factors,
            sample_mode,
            order,
        })
    }

    /// The Khatri-Rao product of the profiles of every mode but the samples.
    fn basis_rows(&self) -> Mat {
        khatri_rao_rows(&self.factors, &self.order[..self.order.len() - 1])
    }

    /// The unfolded array that the factors stand for.
    fn model(&self, basis_rows: &Mat) -> Mat {
        matmul(&self.factors[self.sample_mode], basis_rows)
    }

    /// One least-squares solution of every mode.
    fn sweep(&mut self, unfolded: &[Mat]) -> Result<Sweep> {
        let mut last = None;
        for &mode in &self.order {
            let rest = others(mode, unfolded.len());
            let basis_rows = khatri_rao_rows(&self.factors, &rest);
            let mut gram = self.grams[rest[0]].clone();
            for &m in &rest[1..] {
                gram.data
                    .iter_mut()
                    .zip(&self.grams[m].data)
                    .for_each(|(g, h)| *g *= h);
            }
            if !gram.is_finite() {
                return Err(not_finite());
            }
            let products = mul_bt(&unfolded[mode], &basis_rows);
            self.factors[mode] = match guarded_inverse(&gram) {
                Some(inverse) => matmul(&products, &inverse),
                None => matmul(&unfolded[mode], &pinv(&basis_rows)),
            };
            self.grams[mode] = gram_of(&self.factors[mode]);
            last = Some(Sweep {
                basis_rows,
                products,
                gram,
            });
        }
        last.ok_or_else(not_finite)
    }

    /// `canonicalFactors`: unit profiles with a positive largest entry, the
    /// size in the scores, components by descending length of the scores.
    fn canonical(&mut self) -> Result<()> {
        let rank = self.factors[self.sample_mode].cols;
        let (features, samples) = self.order.split_at(self.order.len() - 1);
        for &mode in features {
            for r in 0..rank {
                let profile = self.factors[mode].column(r);
                let length = norm(&profile);
                if length == 0.0 || !length.is_finite() {
                    return Err(Error::new(
                        "patworks:multiway:DegenerateTensor",
                        format!("One of the {rank} components came out empty: the array has fewer. Ask for fewer components."),
                    ));
                }
                // The first of the largest entries decides the sign.
                let mut pivot = 0;
                for (i, v) in profile.iter().enumerate() {
                    if v.abs() > profile[pivot].abs() {
                        pivot = i;
                    }
                }
                let signed = if profile[pivot] < 0.0 {
                    -length
                } else {
                    length
                };
                scale_column(&mut self.factors[mode], r, 1.0 / signed);
                scale_column(&mut self.factors[samples[0]], r, signed);
            }
        }
        let scores = &self.factors[self.sample_mode];
        let sizes: Vec<f64> = (0..rank).map(|r| -norm(&scores.column(r))).collect();
        let by_size = order_by_f64_keys(&sizes);
        for factor in &mut self.factors {
            let columns: Vec<Vec<f64>> = by_size.iter().map(|&r| factor.column(r)).collect();
            *factor = Mat::from_columns(factor.rows, &columns);
        }
        Ok(())
    }

    /// The end of a fit: `matrix` is the (completed) data without the mean.
    fn finish(mut self, matrix: &Mat, end: Ended) -> Result<TensorModel> {
        self.canonical()?;
        let basis_rows = self.basis_rows();
        let mut model = TensorModel::of(end, matrix, self.factors, basis_rows)?;
        model.factors[self.sample_mode] = model.training_scores.clone();
        model.core_consistency = Some(core_consistency(matrix, &model));
        Ok(model)
    }
}

fn gram_of(factor: &Mat) -> Mat {
    let columns = transpose(factor);
    mul_bt(&columns, &columns)
}

fn scale_column(m: &mut Mat, column: usize, by: f64) {
    for i in 0..m.rows {
        m.data[i * m.cols + column] *= by;
    }
}

fn squared_distance(a: &Mat, b: &Mat) -> f64 {
    let pairs = a.data.iter().zip(&b.data);
    sum_of_squares(&pairs.map(|(x, y)| x - y).collect::<Vec<f64>>())
}

fn fit_complete(data: &[f64], shape: &[usize], options: &ParafacOptions) -> Result<TensorModel> {
    let x = Prepared::new(data, shape, options.sample_mode, options.center)?;
    check_rank(options, &x.sizes, x.sample_mode)?;
    let unfolded = x.unfolded();
    let mut als = Als::start(options, &unfolded, x.sample_mode)?;
    let mut history = vec![squared_distance(&x.matrix, &als.model(&als.basis_rows()))];
    let mut converged = false;
    for iteration in 1..=options.max_iterations {
        let last = als.sweep(&unfolded)?;
        // The residuals from products already at hand; where these lose too
        // many digits, from the residuals themselves.
        let scores = &als.factors[x.sample_mode];
        let along: f64 = scores
            .data
            .iter()
            .zip(&last.products.data)
            .map(|(a, b)| a * b)
            .sum();
        let size: f64 = als.grams[x.sample_mode]
            .data
            .iter()
            .zip(&last.gram.data)
            .map(|(a, b)| a * b)
            .sum();
        let mut objective = x.energy - 2.0 * along + size;
        if objective <= 1e-7 * x.energy || !objective.is_finite() {
            objective = squared_distance(&x.matrix, &als.model(&last.basis_rows));
        }
        if !objective.is_finite() {
            return Err(not_finite());
        }
        let before = history[iteration - 1];
        history.push(objective);
        if iteration > 1 && settled(before, objective, x.energy, options.tolerance) {
            converged = true;
            break;
        }
    }
    let end = Ended {
        sizes: x.sizes,
        sample_mode: x.sample_mode,
        average: x.average,
        objective_history: history,
        converged,
    };
    let mut model = als.finish(&x.matrix, end)?;
    let fitted = matmul(&model.training_scores, &model.basis_rows);
    if let Some(end) = model.objective_history.last_mut() {
        *end = squared_distance(&x.matrix, &fitted);
    }
    Ok(model)
}

fn fit_with_gaps(data: &[f64], shape: &[usize], options: &ParafacOptions) -> Result<TensorModel> {
    let mut x = Gapped::new(data, shape, options.sample_mode, options.center)?;
    check_rank(options, &x.sizes, x.sample_mode)?;
    let mut matrix = centered(&x.filled, &x.average);
    let mut unfolded = unfold_all(&matrix, &x.sizes, x.sample_mode);
    let mut als = Als::start(options, &unfolded, x.sample_mode)?;
    let mut target = x.target();
    let energy = sum_of_squares(&target.data);
    let mut history = vec![x.error_of(&target, &als.model(&als.basis_rows()))];
    let mut converged = false;
    for iteration in 1..=options.max_iterations {
        let last = als.sweep(&unfolded)?;
        let model = als.model(&last.basis_rows);
        if !model.is_finite() {
            return Err(not_finite());
        }
        let objective = x.error_of(&target, &model);
        x.impute(&model, options.center);
        if options.center {
            target = x.target();
        }
        matrix = centered(&x.filled, &x.average);
        unfolded = unfold_all(&matrix, &x.sizes, x.sample_mode);
        let before = history[iteration - 1];
        history.push(objective);
        if iteration > 1 && settled(before, objective, energy, options.tolerance) {
            converged = true;
            break;
        }
    }
    let end = Ended {
        sizes: x.sizes.clone(),
        sample_mode: x.sample_mode,
        average: x.average.clone(),
        objective_history: history,
        converged,
    };
    let mut model = als.finish(&matrix, end)?;
    let fitted = matmul(&model.training_scores, &model.basis_rows);
    if let Some(end) = model.objective_history.last_mut() {
        *end = x.error_of(&target, &fitted);
    }
    (model.missing_indices, model.imputed_values) = x.imputed();
    Ok(model)
}

/// The core consistency of Bro and Kiers (2003), per cent: the least-squares
/// core `G` of the data on the fitted profiles, beside the core of the
/// trilinear model, which is one where all its places are equal and zero
/// elsewhere: `100 (1 - sum((G - T)^2) / R)`. The places off the diagonal
/// depend on how the size of a component is shared among its profiles; every
/// one gets the same part, as in the N-way toolbox (`corcond.m`), so that the
/// value is the same whichever mode the samples are.
fn core_consistency(matrix: &Mat, model: &TensorModel) -> f64 {
    let (data, shape) = fold_mode(matrix, &model.sizes, model.sample_mode);
    let mut factors = model.factors.clone();
    for r in 0..model.basis_rows.rows {
        let lengths: Vec<f64> = factors.iter().map(|f| norm(&f.column(r))).collect();
        // Their geometric mean.
        let part = (lengths.iter().map(|l| l.ln()).sum::<f64>() / lengths.len() as f64).exp();
        for (factor, length) in factors.iter_mut().zip(lengths) {
            if length > 0.0 {
                scale_column(factor, r, part / length);
            }
        }
    }
    let inverses: Vec<Mat> = factors.iter().map(pinv).collect();
    let (core, ranks) = contract(&data, &shape, &inverses);
    let rank = ranks[0];
    // The step from one place on the diagonal to the next.
    let step: usize = (0..ranks.len()).fold(0, |sum, _| sum * rank + 1);
    let apart: f64 = core
        .iter()
        .enumerate()
        .map(|(k, g)| (g - f64::from(u8::from(k % step == 0))).powi(2))
        .sum();
    100.0 * (1.0 - apart / rank as f64)
}

//! `patworks.multiway.Tucker`: an array as a small core and an orthonormal
//! basis for every mode (Tucker 1966).
//!
//! `hosvd` takes the leading left singular vectors of every unfolding (De
//! Lathauwer, De Moor and Vandewalle 2000a), without iterating. `hooi` goes on
//! from there: in every sweep each basis, the samples last, becomes the
//! leading left singular vectors of the array contracted with the others
//! (De Lathauwer, De Moor and Vandewalle 2000b), until the sum of squared
//! residuals changes by at most `tolerance` of itself. The scores of samples
//! are their least-squares amounts on the patterns that core and bases make.
//!
//! With gaps (`missing_x_em`) every round writes the model into them and
//! decomposes the completed array again, by `hosvd` or by one sweep of `hooi`
//! (as [`crate::parafac`]); only observed cells count in the residuals.
//!
//! **Differences.** The signs of the singular vectors are not LAPACK's (the
//! bases are free up to a rotation in any case), and vectors for singular
//! values of zero are orthonormal ones of our choice.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use crate::regressors::linalg::transpose;
use crate::tensor::{
    centered, contract, expand, fold_mode, leading_left, mode_product, others, settled, sizes_text,
    sum_of_squares, unfold_mode, Ended, Gapped, Prepared, TensorModel,
};

#[derive(Clone, Debug, PartialEq)]
pub struct TuckerOptions {
    /// One per mode.
    pub ranks: Vec<usize>,
    /// Which mode the samples are, from 1.
    pub sample_mode: usize,
    /// Subtract the mean sample first.
    pub center: bool,
    /// Go on from the singular vectors by `hooi`.
    pub iterate: bool,
    pub max_iterations: usize,
    pub tolerance: f64,
    /// Fill gaps (NaN) during the fit; without it they are an error.
    pub missing_x_em: bool,
}

impl Default for TuckerOptions {
    fn default() -> Self {
        Self {
            ranks: Vec::new(),
            sample_mode: 1,
            center: true,
            iterate: false,
            max_iterations: 100,
            tolerance: 1e-8,
            missing_x_em: false,
        }
    }
}

/// `fit(Tucker(...), X)` of an array in C order.
pub fn fit_tucker(data: &[f64], shape: &[usize], options: &TuckerOptions) -> Result<TensorModel> {
    if options.ranks.is_empty() {
        return Err(ranks_error(
            "tucker() needs ranks, one for every dimension of the array, for example ranks: [2, 2, 2].".to_string(),
        ));
    }
    if options.missing_x_em && data.iter().any(|v| v.is_nan()) {
        fit_with_gaps(data, shape, options)
    } else {
        fit_complete(data, shape, options)
    }
}

fn ranks_error(message: String) -> Error {
    Error::new("patworks:multiway:Ranks", message)
}

fn check_ranks(options: &TuckerOptions, sizes: &[usize], sample_mode: usize) -> Result<()> {
    let ranks = &options.ranks;
    let (given, array) = (sizes_text(ranks), sizes_text(sizes));
    if ranks.len() != sizes.len() {
        return Err(ranks_error(format!(
            "ranks has {} values, but the array has {} dimensions ({array}): give one for each.",
            ranks.len(),
            sizes.len()
        )));
    }
    if ranks.iter().zip(sizes).any(|(r, s)| r > s) {
        return Err(ranks_error(format!(
            "The ranks {given} do not fit an array of {array}: none may be above its size."
        )));
    }
    if options.center && ranks[sample_mode] >= sizes[sample_mode] {
        return Err(ranks_error(format!(
            "The rank of the samples is {}; with center: true it must be below their number, {}.",
            ranks[sample_mode], sizes[sample_mode]
        )));
    }
    Ok(())
}

/// An array decomposed: bases, core, and the array they stand for.
struct Decomposed {
    factors: Vec<Mat>,
    core: Vec<f64>,
    fitted: Vec<f64>,
}

impl Decomposed {
    fn of(data: &[f64], sizes: &[usize], ranks: &[usize], factors: Vec<Mat>) -> Self {
        let transposed: Vec<Mat> = factors.iter().map(transpose).collect();
        let (core, _) = contract(data, sizes, &transposed);
        let fitted = expand(&core, ranks, &factors);
        Self {
            factors,
            core,
            fitted,
        }
    }

    /// The truncated singular vectors of every unfolding.
    fn hosvd(data: &[f64], sizes: &[usize], ranks: &[usize]) -> Result<Self> {
        let factors = (0..sizes.len())
            .map(|mode| {
                leading_left(&unfold_mode(data, sizes, mode), ranks[mode]).ok_or_else(|| {
                    ranks_error(format!(
                        "Rank {} of mode {} is more than the other sizes of the array ({}) allow.",
                        ranks[mode],
                        mode + 1,
                        sizes_text(sizes)
                    ))
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self::of(data, sizes, ranks, factors))
    }

    /// One sweep of HOOI over the modes, the samples last.
    fn swept(
        self,
        data: &[f64],
        sizes: &[usize],
        ranks: &[usize],
        sample_mode: usize,
    ) -> Result<Self> {
        let mut factors = self.factors;
        let mut modes = others(sample_mode, sizes.len());
        modes.push(sample_mode);
        for mode in modes {
            let mut now = (data.to_vec(), sizes.to_vec());
            for other in others(mode, sizes.len()) {
                now = mode_product(&now.0, &now.1, &transpose(&factors[other]), other);
            }
            let contracted = unfold_mode(&now.0, &now.1, mode);
            factors[mode] = leading_left(&contracted, ranks[mode]).ok_or_else(|| {
                ranks_error(format!(
                    "The ranks {} cannot be used together with algorithm: \"hooi\": none may be above the product of the others.",
                    sizes_text(ranks)
                ))
            })?;
        }
        Ok(Self::of(data, sizes, ranks, factors))
    }

    /// The end of a fit: `matrix` is the (completed) data without the mean.
    fn finish(self, matrix: &Mat, ranks: &[usize], end: Ended) -> Result<TensorModel> {
        let rest = others(end.sample_mode, ranks.len());
        let most: usize = rest.iter().map(|&m| ranks[m]).product();
        if ranks[end.sample_mode] > most {
            return Err(Error::new(
                "patworks:multiway:DegenerateTensor",
                format!(
                    "The rank of the samples is {}, but the other ranks make only {most} different patterns ({}), so some would repeat others. Give the samples a rank of at most {most}, or the other modes higher ones.",
                    ranks[end.sample_mode],
                    sizes_text(&rest.iter().map(|&m| ranks[m]).collect::<Vec<_>>())
                ),
            ));
        }
        let mut patterns = (self.core.clone(), ranks.to_vec());
        for mode in rest {
            patterns = mode_product(&patterns.0, &patterns.1, &self.factors[mode], mode);
        }
        let basis_rows = unfold_mode(&patterns.0, &patterns.1, end.sample_mode);
        let mut model = TensorModel::of(end, matrix, self.factors, basis_rows)?;
        model.core = Some((self.core, ranks.to_vec()));
        Ok(model)
    }
}

fn fit_complete(data: &[f64], shape: &[usize], options: &TuckerOptions) -> Result<TensorModel> {
    let x = Prepared::new(data, shape, options.sample_mode, options.center)?;
    check_ranks(options, &x.sizes, x.sample_mode)?;
    let (array, sizes) = fold_mode(&x.matrix, &x.sizes, x.sample_mode);
    let ranks = &options.ranks;
    let error = |of: &Decomposed| {
        let apart = array.iter().zip(&of.fitted).map(|(a, b)| a - b);
        sum_of_squares(&apart.collect::<Vec<f64>>())
    };
    let mut now = Decomposed::hosvd(&array, &sizes, ranks)?;
    let mut history = vec![error(&now)];
    let mut converged = false;
    let sweeps = if options.iterate {
        options.max_iterations
    } else {
        0
    };
    for iteration in 1..=sweeps {
        now = now.swept(&array, &sizes, ranks, x.sample_mode)?;
        let before = history[iteration - 1];
        let objective = error(&now);
        history.push(objective);
        if iteration > 1 && settled(before, objective, x.energy, options.tolerance) {
            converged = true;
            break;
        }
    }
    let end = Ended {
        sizes,
        sample_mode: x.sample_mode,
        average: x.average,
        objective_history: history,
        converged,
    };
    let mut model = now.finish(&x.matrix, ranks, end)?;
    if !options.iterate {
        model.termination_reason = "hosvd-completed";
    }
    Ok(model)
}

fn fit_with_gaps(data: &[f64], shape: &[usize], options: &TuckerOptions) -> Result<TensorModel> {
    let mut x = Gapped::new(data, shape, options.sample_mode, options.center)?;
    check_ranks(options, &x.sizes, x.sample_mode)?;
    let (sizes, sample_mode, ranks) = (x.sizes.clone(), x.sample_mode, &options.ranks);
    let mut target = x.target();
    let energy = sum_of_squares(&target.data);
    let mut matrix = centered(&x.filled, &x.average);
    let (array, _) = fold_mode(&matrix, &sizes, sample_mode);
    let mut now = Decomposed::hosvd(&array, &sizes, ranks)?;
    let mut fitted = unfold_mode(&now.fitted, &sizes, sample_mode);
    let mut history = vec![x.error_of(&target, &fitted)];
    let mut converged = false;
    for iteration in 1..=options.max_iterations {
        x.impute(&fitted, options.center);
        if options.center {
            target = x.target();
        }
        matrix = centered(&x.filled, &x.average);
        let (array, _) = fold_mode(&matrix, &sizes, sample_mode);
        now = if options.iterate {
            now.swept(&array, &sizes, ranks, sample_mode)?
        } else {
            Decomposed::hosvd(&array, &sizes, ranks)?
        };
        fitted = unfold_mode(&now.fitted, &sizes, sample_mode);
        let before = history[iteration - 1];
        let objective = x.error_of(&target, &fitted);
        history.push(objective);
        if iteration > 1 && settled(before, objective, energy, options.tolerance) {
            converged = true;
            break;
        }
    }
    let end = Ended {
        sizes: x.sizes.clone(),
        sample_mode,
        average: x.average.clone(),
        objective_history: history,
        converged,
    };
    let mut model = now.finish(&matrix, ranks, end)?;
    (model.missing_indices, model.imputed_values) = x.imputed();
    Ok(model)
}

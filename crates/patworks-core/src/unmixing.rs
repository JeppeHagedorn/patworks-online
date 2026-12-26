//! `patworks.detection.unmixSuccessiveProjection`: the pure pixels of an
//! image and the fractions of every pixel.
//!
//! **Pure pixels** by the successive projection algorithm (Gillis and Vavasis
//! 2014): the first is the pixel with the longest spectrum, every next one the
//! pixel farthest from the span of those already chosen; of pixels equally
//! far, the first. A distance that is rounding beside the length of the first
//! (`eps(first) · max(pixels, bands)`) ends in an error: the image has no more
//! independent spectra.
//!
//! **Fractions** by fully constrained least squares: nonnegative and summing
//! to one. One pure pixel takes everything; for two there is a closed form;
//! for three or more, accelerated projected gradient (FISTA) from equal
//! fractions, on the spectra minus the mean of the pure ones (the fractions
//! sum to one, so the fit is the same), with the largest eigenvalue of the
//! Gram matrix as step bound, until no fraction of the block changes by the
//! tolerance. PATworks works through `tile_size` pixels at a time; as the
//! stopping rule looks at one block, its size is part of the result, within
//! about the tolerance.
//!
//! The successive projections of [`crate::variable_selection`] choose
//! variables, not pixels.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::sort::sort_f64;
use crate::spectral_distance::spacing;
use crate::svd::svd_econ;

#[derive(Clone, Debug, PartialEq)]
pub struct UnmixingOptions {
    /// Steps of the fraction solver at most, per block of pixels.
    pub max_iterations: usize,
    /// It ends when no fraction changes by this much.
    pub tolerance: f64,
    /// Pixels in one block.
    pub tile_size: usize,
}

impl Default for UnmixingOptions {
    fn default() -> Self {
        UnmixingOptions {
            max_iterations: 500,
            tolerance: 1e-8,
            tile_size: 8192,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Unmixing {
    /// The spectra of the chosen pixels, count x bands.
    pub endmembers: Mat,
    /// Their rows, in the order of choice.
    pub pixels: Vec<usize>,
    /// Pixels x count; NaN for a pixel that is left out.
    pub abundances: Mat,
    /// Length of what the fractions do not explain, per pixel; NaN as above.
    pub residual: Vec<f64>,
    /// Whether every block settled within `max_iterations`.
    pub converged: bool,
    /// The most steps a block took; 1 for one or two pure pixels.
    pub iterations: usize,
}

/// `x`: one pixel per row. `mask`: the pixels to use (all when None); the
/// others may hold anything.
pub fn unmix_successive_projection(
    x: &Mat,
    count: usize,
    mask: Option<&[bool]>,
    options: &UnmixingOptions,
) -> Result<Unmixing> {
    let positive = |ok: bool, what: &str| match ok {
        true => Ok(()),
        false => Err(Error::new("MATLAB:validators:mustBePositive", what)),
    };
    positive(
        count > 0,
        "The number of endmembers must be a positive whole number.",
    )?;
    positive(
        options.max_iterations > 0 && options.tile_size > 0,
        "MaxIterations and TileSize must be positive whole numbers.",
    )?;
    positive(
        options.tolerance > 0.0 && options.tolerance.is_finite(),
        "Tolerance must be a finite number above 0.",
    )?;
    if mask.is_some_and(|m| m.len() != x.rows) {
        return Err(Error::new(
            "patworks:detection:Mask",
            format!("Mask must have one entry per pixel, {}.", x.rows),
        ));
    }
    let used: Vec<usize> = (0..x.rows)
        .filter(|i| mask.map_or(true, |m| m[*i]))
        .collect();
    if count > used.len().min(x.cols) {
        return Err(Error::new(
            "patworks:detection:Rank",
            format!(
                "A count of {count} needs at least as many pixels in use, and as many variables; there are {} and {}.",
                used.len(),
                x.cols
            ),
        ));
    }
    if used
        .iter()
        .any(|i| x.row(*i).iter().any(|v| !v.is_finite()))
    {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "The spectra of the pixels to use must be finite numbers.",
        ));
    }

    let pixels = pure_pixels(x, &used, count)?;
    let endmembers = x.select_rows(&pixels);
    let solver = Fractions::of(&endmembers);
    let mut abundances = Mat::zeros(x.rows, count);
    abundances.data.fill(f64::NAN);
    let mut residual = vec![f64::NAN; x.rows];
    let (mut converged, mut iterations) = (true, 0);
    for block in used.chunks(options.tile_size) {
        let (fractions, steps, settled) = solver.solve(x, block, options);
        iterations = iterations.max(steps);
        converged &= settled;
        for (k, &i) in block.iter().enumerate() {
            let mut rest = x.row(i).to_vec();
            for (e, share) in fractions.row(k).iter().enumerate() {
                for (r, v) in rest.iter_mut().zip(endmembers.row(e)) {
                    *r -= share * v;
                }
            }
            residual[i] = dot(&rest, &rest).sqrt();
            abundances.row_mut(i).copy_from_slice(fractions.row(k));
        }
    }
    Ok(Unmixing {
        endmembers,
        pixels,
        abundances,
        residual,
        converged,
        iterations,
    })
}

fn pure_pixels(x: &Mat, used: &[usize], count: usize) -> Result<Vec<usize>> {
    let mut directions: Vec<Vec<f64>> = Vec::with_capacity(count);
    let mut chosen = Vec::with_capacity(count);
    let mut peak = 0.0;
    // What the directions leave of a spectrum: all of them off the spectrum itself, at once.
    let left = |row: &[f64], directions: &[Vec<f64>], rest: &mut Vec<f64>| {
        rest.clear();
        rest.extend_from_slice(row);
        for q in directions {
            let along = dot(row, q);
            for (r, v) in rest.iter_mut().zip(q) {
                *r -= along * v;
            }
        }
    };
    let mut rest = Vec::with_capacity(x.cols);
    for j in 0..count {
        let (mut best, mut row) = (f64::NEG_INFINITY, used[0]);
        for &i in used {
            left(x.row(i), &directions, &mut rest);
            let length = dot(&rest, &rest).sqrt();
            if length > best {
                (best, row) = (length, i);
            }
        }
        if best == f64::INFINITY {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "The spectra are too large to compute with (above about 1e150): divide them by a constant.",
            ));
        }
        if j == 0 {
            peak = best;
        }
        if best <= spacing(peak) * used.len().max(x.cols) as f64 {
            let what = match j {
                0 => "The spectra of the pixels are 0 throughout: there is no pure one among them.".to_string(),
                1 => format!("All pixels have the same spectrum, but for its size: {count} pure ones cannot be found."),
                _ => format!("The image has only {j} independent spectra: {count} pure ones cannot be found."),
            };
            return Err(Error::new("patworks:detection:Rank", what));
        }
        left(x.row(row), &directions, &mut rest);
        directions.push(rest.iter().map(|v| v / best).collect());
        chosen.push(row);
    }
    Ok(chosen)
}

/// The fractions of pixels for fixed pure spectra.
struct Fractions<'a> {
    pure: &'a Mat,
    origin: Vec<f64>,
    /// The pure spectra minus their mean.
    centered: Mat,
    /// `centered * centered'`, and its largest eigenvalue.
    gram: Mat,
    bound: f64,
}

impl Fractions<'_> {
    fn of(pure: &Mat) -> Fractions<'_> {
        let origin = pure.column_means();
        let mut centered = pure.clone();
        for e in 0..pure.rows {
            for (v, m) in centered.row_mut(e).iter_mut().zip(&origin) {
                *v -= m;
            }
        }
        let count = pure.rows;
        let mut gram = Mat::zeros(count, count);
        for a in 0..count {
            for b in 0..count {
                gram.data[a * count + b] = dot(centered.row(a), centered.row(b));
            }
        }
        let bound = svd_econ(&gram).s[0];
        Fractions {
            pure,
            origin,
            centered,
            gram,
            bound,
        }
    }

    /// (fractions, steps, whether they settled) of the rows `block` of `x`.
    fn solve(&self, x: &Mat, block: &[usize], options: &UnmixingOptions) -> (Mat, usize, bool) {
        let count = self.pure.rows;
        let mut a = Mat::zeros(block.len(), count);
        if count == 1 {
            a.data.fill(1.0);
            return (a, 1, true);
        }
        if count == 2 {
            let (first, second) = (self.pure.row(0), self.pure.row(1));
            let direction: Vec<f64> = first.iter().zip(second).map(|(p, q)| p - q).collect();
            let length = dot(&direction, &direction);
            for (k, &i) in block.iter().enumerate() {
                let along: f64 = x
                    .row(i)
                    .iter()
                    .zip(second)
                    .zip(&direction)
                    .map(|((v, q), d)| (v - q) * d)
                    .sum();
                let fraction = (along / length).clamp(0.0, 1.0);
                a.row_mut(k).copy_from_slice(&[fraction, 1.0 - fraction]);
            }
            return (a, 1, true);
        }
        // The pixels on the centred pure spectra.
        let mut target = Mat::zeros(block.len(), count);
        for (k, &i) in block.iter().enumerate() {
            let shifted: Vec<f64> = x
                .row(i)
                .iter()
                .zip(&self.origin)
                .map(|(v, m)| v - m)
                .collect();
            for (e, v) in target.row_mut(k).iter_mut().enumerate() {
                *v = dot(&shifted, self.centered.row(e));
            }
        }
        a.data.fill(1.0 / count as f64);
        let mut ahead = a.clone();
        let mut momentum = 1.0f64;
        let mut next = vec![0.0; count];
        let mut sorted = vec![0.0; count];
        for step in 1..=options.max_iterations {
            let following = (1.0 + (1.0 + 4.0 * momentum * momentum).sqrt()) / 2.0;
            let push = (momentum - 1.0) / following;
            let mut change = 0.0f64;
            for k in 0..block.len() {
                let from = ahead.row(k);
                for (e, v) in next.iter_mut().enumerate() {
                    *v = from[e] - (dot(from, self.gram.row(e)) - target.get(k, e)) / self.bound;
                }
                onto_simplex(&mut next, &mut sorted);
                let now = &mut a.data[k * count..(k + 1) * count];
                let ahead = ahead.row_mut(k);
                for e in 0..count {
                    let moved = next[e] - now[e];
                    change = change.max(moved.abs());
                    ahead[e] = next[e] + push * moved;
                    now[e] = next[e];
                }
            }
            momentum = following;
            if change < options.tolerance {
                return (a, step, true);
            }
        }
        (a, options.max_iterations, false)
    }
}

/// The nearest point whose entries are nonnegative and sum to one.
fn onto_simplex(x: &mut [f64], sorted: &mut [f64]) {
    sorted.copy_from_slice(x);
    sort_f64(sorted);
    let (mut sum, mut threshold) = (0.0, 0.0);
    for (k, v) in sorted.iter().rev().enumerate() {
        sum += v;
        let at = (sum - 1.0) / (k + 1) as f64;
        if *v > at {
            threshold = at;
        }
    }
    x.iter_mut().for_each(|v| *v = (*v - threshold).max(0.0));
}

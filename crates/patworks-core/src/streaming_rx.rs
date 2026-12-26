//! `patworks.detection.StreamingRX`: how far every pixel of a line-scan
//! camera lies from the background of the lines before it (Reed and Yu 1990).
//!
//! The distance is that of Mahalanobis, to a mean and covariance that follow
//! the lines: each new line counts with the weight `momentum`. The first
//! `warmup_lines` are only learned from. A spectrum is first reduced to
//! `num_projections` sparse random projections (Li, Hastie and Church 2006:
//! one in `sqrt(bands)` bands counts, with a random sign); with as many as
//! bands or more it stays as it is. Pixels beyond `update_limit` are not
//! learned from, and a line of which fewer than two are left changes nothing.
//!
//! The projections are drawn from mt19937ar as MATLAB documents it (`rand`
//! column by column, then `randi` for a projection without a band).
//!
//! The state after a line depends on the lines alone, not on how many are
//! given at once.

use crate::error::{Error, Result};
use crate::matrix::{dot, Mat};
use crate::mt19937::Mt19937;
use crate::regressors::linalg::{cholesky_upper, solve_rt};

#[derive(Clone, Debug, PartialEq)]
pub struct RxOptions {
    pub num_projections: usize,
    /// Weight of a new line, above 0 and at most 1.
    pub momentum: f64,
    pub warmup_lines: usize,
    /// Added to every variance, in the squared units of the spectra.
    pub regularization: f64,
    pub seed: u32,
    /// Pixels farther than this are not learned from; infinite for none.
    pub update_limit: f64,
}

impl Default for RxOptions {
    fn default() -> Self {
        RxOptions {
            num_projections: 8,
            momentum: 0.1,
            warmup_lines: 10,
            regularization: 1e-6,
            seed: 380,
            update_limit: f64::INFINITY,
        }
    }
}

/// What the lines so far have left.
#[derive(Clone, Debug)]
pub struct Background {
    /// Bands x projections.
    pub projection: Mat,
    /// Of the projected spectra.
    pub mean: Vec<f64>,
    pub covariance: Mat,
}

#[derive(Clone, Debug)]
pub struct StreamingRx {
    options: RxOptions,
    background: Option<Background>,
    lines_seen: usize,
}

impl StreamingRx {
    pub fn new(options: RxOptions) -> Result<StreamingRx> {
        StreamingRx::resume(options, None, 0)
    }

    /// The detector after `lines_seen` lines that left `background`.
    pub fn resume(
        options: RxOptions,
        background: Option<Background>,
        lines_seen: usize,
    ) -> Result<StreamingRx> {
        let o = &options;
        let fits = background.as_ref().map_or(lines_seen == 0, |b| {
            let d = b.projection.cols;
            lines_seen > 0 && b.mean.len() == d && b.covariance.rows == d && b.covariance.cols == d
        });
        if !(o.num_projections > 0
            && o.warmup_lines > 0
            && o.momentum > 0.0
            && o.momentum <= 1.0
            && o.regularization > 0.0
            && o.regularization.is_finite()
            && o.update_limit > 0.0
            && fits)
        {
            return Err(Error::new(
                "MATLAB:validators:mustBePositive",
                "NumProjections and WarmupLines must be at least 1, Momentum above 0 and at most 1, Regularization finite and above 0, and UpdateLimit above 0.",
            ));
        }
        Ok(StreamingRx {
            options,
            background,
            lines_seen,
        })
    }

    pub fn background(&self) -> Option<&Background> {
        self.background.as_ref()
    }

    pub fn lines_seen(&self) -> usize {
        self.lines_seen
    }

    /// The distances of the pixels of `height` lines, one row of `x` per
    /// pixel, down the first column of the strip (one pixel of every line),
    /// then down the second. NaN in the lines that are only learned from.
    /// When it fails, the detector is as it was.
    pub fn score(&mut self, x: &Mat, height: usize) -> Result<Vec<f64>> {
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:expectedFinite",
                "The spectra of the lines must be finite numbers.",
            ));
        }
        if height == 0 || x.cols == 0 || x.rows % height != 0 || x.rows / height < 2 {
            return Err(Error::new(
                "patworks:detection:Line",
                format!(
                    "A line needs at least two pixels, and every line the same number; got {} pixels in {height} lines.",
                    x.rows
                ),
            ));
        }
        let width = x.rows / height;
        let mut background = match &self.background {
            None => Background {
                projection: projection(x.cols, &self.options),
                mean: Vec::new(),
                covariance: Mat::zeros(0, 0),
            },
            Some(background) if background.projection.rows != x.cols => {
                return Err(Error::new(
                    "patworks:detection:Bands",
                    format!(
                        "The lines before had {} bands, these have {}: start a new detector for another camera or range.",
                        background.projection.rows, x.cols
                    ),
                ))
            }
            Some(background) => background.clone(),
        };
        // The bands that count in each projection.
        let used: Vec<Vec<(usize, f64)>> = (0..background.projection.cols)
            .map(|c| {
                let column = background.projection.column(c);
                column
                    .into_iter()
                    .enumerate()
                    .filter(|(_, v)| *v != 0.0)
                    .collect()
            })
            .collect();
        let mut distances = vec![f64::NAN; x.rows];
        let mut seen = self.lines_seen;
        for line in 0..height {
            let mut z = Mat::zeros(width, used.len());
            for pixel in 0..width {
                let spectrum = x.row(line + height * pixel);
                for (out, bands) in z.row_mut(pixel).iter_mut().zip(&used) {
                    *out = bands.iter().map(|(j, w)| spectrum[*j] * w).sum();
                }
            }
            if seen >= self.options.warmup_lines {
                let line_distances = self.distances(&background, &z)?;
                for (pixel, distance) in line_distances.iter().enumerate() {
                    distances[line + height * pixel] = *distance;
                }
                let near: Vec<usize> = (0..width)
                    .filter(|p| line_distances[*p] <= self.options.update_limit)
                    .collect();
                if near.len() < 2 {
                    seen += 1;
                    continue;
                }
                z = z.select_rows(&near);
            }
            learn(
                &mut background,
                &z,
                (seen > 0).then_some(self.options.momentum),
            );
            seen += 1;
        }
        self.background = Some(background);
        self.lines_seen = seen;
        Ok(distances)
    }

    fn distances(&self, background: &Background, z: &Mat) -> Result<Vec<f64>> {
        let mut covariance = background.covariance.clone();
        for j in 0..covariance.rows {
            covariance.data[j * covariance.cols + j] += self.options.regularization;
        }
        let factor = cholesky_upper(&covariance).ok_or_else(|| {
            Error::new(
                "MATLAB:posdef",
                format!(
                    "The covariance of the background has no inverse: a regularization of {} is lost beside variances as large as {:.2e}. Give a larger one, or divide the spectra by a constant.",
                    self.options.regularization,
                    (0..covariance.rows).fold(0.0f64, |m, j| m.max(covariance.get(j, j)))
                ),
            )
        })?;
        Ok((0..z.rows)
            .map(|i| {
                let from: Vec<f64> = z
                    .row(i)
                    .iter()
                    .zip(&background.mean)
                    .map(|(v, m)| v - m)
                    .collect();
                let whitened = solve_rt(&factor, &from);
                dot(&whitened, &whitened).sqrt()
            })
            .collect())
    }
}

/// Take a line's projected spectra into the background with a weight; None for the first line, which is all there is.
fn learn(background: &mut Background, z: &Mat, weight: Option<f64>) {
    let d = z.cols;
    let center = z.column_means();
    let mut covariance = Mat::zeros(d, d);
    for i in 0..z.rows {
        let from: Vec<f64> = z.row(i).iter().zip(&center).map(|(v, m)| v - m).collect();
        for (a, v) in from.iter().enumerate() {
            for (sum, w) in covariance.row_mut(a).iter_mut().zip(&from) {
                *sum += v * w;
            }
        }
    }
    covariance
        .data
        .iter_mut()
        .for_each(|v| *v /= (z.rows - 1) as f64);
    let Some(weight) = weight else {
        background.mean = center;
        background.covariance = covariance;
        return;
    };
    for (old, new) in background.mean.iter_mut().zip(&center) {
        *old += weight * (new - *old);
    }
    for (old, new) in background.covariance.data.iter_mut().zip(&covariance.data) {
        *old += weight * (new - *old);
    }
}

fn projection(bands: usize, options: &RxOptions) -> Mat {
    let count = bands.min(options.num_projections);
    let mut out = Mat::zeros(bands, count);
    if count == bands {
        for j in 0..bands {
            out.data[j * bands + j] = 1.0;
        }
        return out;
    }
    let mut stream = Mt19937::matlab(options.seed);
    let density = 1.0 / (bands as f64).sqrt();
    for c in 0..count {
        for j in 0..bands {
            let r = stream.rand();
            out.data[j * count + c] = if r < density / 2.0 {
                1.0
            } else if r >= 1.0 - density / 2.0 {
                -1.0
            } else {
                0.0
            };
        }
    }
    for c in 0..count {
        if (0..bands).all(|j| out.data[j * count + c] == 0.0) {
            out.data[(stream.randi(bands) - 1) * count + c] = 1.0;
        }
    }
    let scale = (count as f64 * density).sqrt();
    out.data.iter_mut().for_each(|v| *v /= scale);
    out
}

//! `patworks.adaptation.XAxisInterpolator`: resample spectra onto a common
//! axis grid, as MATLAB's `interp1(..., 'linear')`, `spline` (not-a-knot
//! cubic spline) and `pchip` (Fritsch-Carlson shape-preserving cubic), with
//! PATworks' end fills.
//!
//! The input axis is one axis shared by every row or one axis per row; each
//! must be strictly monotonic (a descending wavenumber axis is reversed
//! together with its values). Grid points strictly below the lowest or
//! above the highest input value get the fill (`Left`, `Right`: a value,
//! NaN by default, or the spectrum's own end value); the others are
//! interpolated, so no method ever extrapolates.

use crate::error::{Error, Result};
use crate::matrix::Mat;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Linear,
    /// MATLAB `spline`: not-a-knot ends (a parabola for three points, a line
    /// for two).
    Cubic,
    /// MATLAB `pchip`.
    Pchip,
}

impl Method {
    pub fn parse(text: &str) -> Result<Method> {
        match text {
            "linear" => Ok(Method::Linear),
            "cubic" => Ok(Method::Cubic),
            "pchip" => Ok(Method::Pchip),
            _ => Err(Error::new(
                "MATLAB:validators:mustBeMember",
                format!("Method must be \"linear\", \"cubic\" or \"pchip\"; got \"{text}\"."),
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Method::Linear => "linear",
            Method::Cubic => "cubic",
            Method::Pchip => "pchip",
        }
    }
}

/// The value given to grid points outside the input axis.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fill {
    /// A constant (NaN by default).
    Value(f64),
    /// The spectrum's value at that end of its axis (MATLAB `[]`).
    End,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Interpolator {
    pub common: Vec<f64>,
    pub method: Method,
    pub left: Fill,
    pub right: Fill,
}

fn axis_error(message: &str) -> Error {
    Error::new("patworks:adaptation:InvalidAxis", message)
}

fn strictly_monotonic(values: &[f64]) -> Option<bool> {
    let ascending = values.windows(2).all(|w| w[1] > w[0]);
    let descending = values.windows(2).all(|w| w[1] < w[0]);
    if ascending {
        Some(true)
    } else if descending {
        Some(false)
    } else {
        None
    }
}

impl Interpolator {
    /// The constructor and `fitCore`: the grid needs at least two finite,
    /// strictly monotonic values.
    pub fn new(common: Vec<f64>, method: Method, left: Fill, right: Fill) -> Result<Self> {
        if common.iter().any(|v| !v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "CommonXAxis must be finite.",
            ));
        }
        if common.len() < 2 || strictly_monotonic(&common).is_none() {
            return Err(axis_error(
                "CommonXAxis needs at least two strictly monotonic coordinates.",
            ));
        }
        Ok(Interpolator {
            common,
            method,
            left,
            right,
        })
    }

    /// Resample the rows of `x`; `axis` has one value per column (shared) or
    /// `rows * cols` values, row-major (one axis per row).
    pub fn transform(&self, x: &Mat, axis: &[f64]) -> Result<Mat> {
        if axis.is_empty() {
            return Err(Error::new(
                "patworks:adaptation:MissingAxis",
                "Metadata.XAxis is required for spectral interpolation.",
            ));
        }
        if x.rows == 0 || x.cols == 0 {
            return Err(Error::new(
                "MATLAB:validators:mustBeNonempty",
                "Spectra must not be empty.",
            ));
        }
        if !x.is_finite() {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Spectra must be finite (no NaN or Inf).",
            ));
        }
        let shared = axis.len() == x.cols;
        if !shared && axis.len() != x.rows * x.cols {
            return Err(Error::new(
                "patworks:adaptation:AxisSize",
                "XAxis must be a spectral vector or a matrix the same size as X.",
            ));
        }
        if axis.iter().any(|v| !v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "XAxis must be finite.",
            ));
        }
        let rows_axes = if shared { 1 } else { x.rows };
        let mut ascending = Vec::with_capacity(rows_axes);
        for r in 0..rows_axes {
            let a = &axis[r * x.cols..(r + 1) * x.cols];
            match strictly_monotonic(a) {
                Some(up) => ascending.push(up),
                None => {
                    return Err(axis_error(
                        "XAxis must be strictly monotonic along each spectrum.",
                    ))
                }
            }
        }
        let width = self.common.len();
        let mut out = Mat::zeros(x.rows, width);
        let mut coordinates = Vec::with_capacity(x.cols);
        let mut values = Vec::with_capacity(x.cols);
        for i in 0..x.rows {
            let r = if shared { 0 } else { i };
            coordinates.clear();
            values.clear();
            coordinates.extend_from_slice(&axis[r * x.cols..(r + 1) * x.cols]);
            values.extend_from_slice(x.row(i));
            // A one-point axis counts as ascending (MATLAB: all([] < 0)
            // is true, and flipping one point changes nothing).
            if !ascending[r] && x.cols > 1 {
                coordinates.reverse();
                values.reverse();
            }
            self.interpolate_row(&coordinates, &values, out.row_mut(i))?;
        }
        Ok(out)
    }

    fn interpolate_row(&self, x: &[f64], y: &[f64], out: &mut [f64]) -> Result<()> {
        let n = x.len();
        let (low, high) = (x[0], x[n - 1]);
        let slopes = match self.method {
            Method::Linear => None,
            _ if n < 2 => {
                return Err(Error::new(
                    "MATLAB:chckxy:NotEnoughPts",
                    "There should be at least two data points.",
                ))
            }
            Method::Cubic => Some(spline_slopes(x, y)),
            Method::Pchip => Some(pchip_slopes(x, y)),
        };
        for (target, &q) in out.iter_mut().zip(&self.common) {
            *target = if q < low {
                match self.left {
                    Fill::Value(v) => v,
                    Fill::End => y[0],
                }
            } else if q > high {
                match self.right {
                    Fill::Value(v) => v,
                    Fill::End => y[n - 1],
                }
            } else if n == 1 {
                y[0]
            } else {
                // Interval k with x[k] <= q < x[k+1]; the last includes x[n-1].
                let k = x.partition_point(|&v| v <= q).clamp(1, n - 1) - 1;
                let h = x[k + 1] - x[k];
                let t = q - x[k];
                match &slopes {
                    // interp1 returns the data value at the last knot.
                    None if q == x[k + 1] => y[k + 1],
                    None => y[k] + t * ((y[k + 1] - y[k]) / h),
                    Some(d) => {
                        // pwch: Hermite cubic, Horner form as ppval.
                        let delta = (y[k + 1] - y[k]) / h;
                        let c2 = (3.0 * delta - 2.0 * d[k] - d[k + 1]) / h;
                        let c3 = (d[k] - 2.0 * delta + d[k + 1]) / (h * h);
                        ((c3 * t + c2) * t + d[k]) * t + y[k]
                    }
                }
            };
        }
        Ok(())
    }
}

/// End-point derivatives of MATLAB's `spline` with not-a-knot conditions
/// (spline.m: a line for two points, the interpolating parabola for three,
/// otherwise the tridiagonal system for the slopes).
pub(crate) fn spline_slopes(x: &[f64], y: &[f64]) -> Vec<f64> {
    let n = x.len();
    let dx: Vec<f64> = x.windows(2).map(|w| w[1] - w[0]).collect();
    let divdif: Vec<f64> = (0..n - 1).map(|k| (y[k + 1] - y[k]) / dx[k]).collect();
    if n == 2 {
        return vec![divdif[0]; 2];
    }
    if n == 3 {
        // The parabola through the three points; its slopes at the knots.
        let c2 = (divdif[1] - divdif[0]) / (x[2] - x[0]);
        let s0 = divdif[0] - c2 * dx[0];
        return vec![s0, s0 + 2.0 * c2 * dx[0], s0 + 2.0 * c2 * (x[2] - x[0])];
    }
    let x31 = x[2] - x[0];
    let xn = x[n - 1] - x[n - 3];
    let mut b = vec![0.0; n];
    b[0] = ((dx[0] + 2.0 * x31) * dx[1] * divdif[0] + dx[0] * dx[0] * divdif[1]) / x31;
    for k in 1..n - 1 {
        b[k] = 3.0 * (dx[k] * divdif[k - 1] + dx[k - 1] * divdif[k]);
    }
    b[n - 1] = (dx[n - 2] * dx[n - 2] * divdif[n - 3]
        + (2.0 * xn + dx[n - 2]) * dx[n - 3] * divdif[n - 2])
        / xn;
    // Tridiagonal: sub[k] = c(k, k-1), diag[k], sup[k] = c(k, k+1).
    let mut sub = vec![0.0; n];
    let mut diag = vec![0.0; n];
    let mut sup = vec![0.0; n];
    diag[0] = dx[1];
    sup[0] = x31;
    for k in 1..n - 1 {
        sub[k] = dx[k];
        diag[k] = 2.0 * (dx[k] + dx[k - 1]);
        sup[k] = dx[k - 1];
    }
    sub[n - 1] = xn;
    diag[n - 1] = dx[n - 3];
    solve_tridiagonal(sub, diag, sup, b)
}

/// Gaussian elimination with partial pivoting on a tridiagonal system (the
/// band LU of MATLAB's sparse `\`).
fn solve_tridiagonal(sub: Vec<f64>, diag: Vec<f64>, sup: Vec<f64>, mut b: Vec<f64>) -> Vec<f64> {
    let n = diag.len();
    // Row k holds columns k-1..=k+2 after pivoting: a[k] = [k-1, k, k+1, k+2].
    let mut rows: Vec<[f64; 4]> = (0..n)
        .map(|k| [sub[k], diag[k], if k + 1 < n { sup[k] } else { 0.0 }, 0.0])
        .collect();
    // Work with entries indexed by column: entry(k, c) = rows[k][c + 1 - k].
    for k in 0..n.saturating_sub(1) {
        // Candidates for the pivot in column k: rows k and k+1.
        let here = rows[k][1].abs();
        let below = rows[k + 1][0].abs();
        if below > here {
            // Swap rows k and k+1, re-indexing to row k's frame.
            let upper = rows[k];
            let lower = rows[k + 1];
            // lower in its own frame: [k, k+1, k+2, k+3] -> row k frame [k-1, k, k+1, k+2].
            rows[k] = [0.0, lower[0], lower[1], lower[2]];
            // upper (frame k) moved to row k+1 (frame k+1: [k, k+1, k+2, k+3]).
            rows[k + 1] = [upper[1], upper[2], upper[3], 0.0];
            b.swap(k, k + 1);
        }
        let pivot = rows[k][1];
        if pivot == 0.0 {
            continue;
        }
        let factor = rows[k + 1][0] / pivot;
        rows[k + 1][0] = 0.0;
        rows[k + 1][1] -= factor * rows[k][2];
        rows[k + 1][2] -= factor * rows[k][3];
        b[k + 1] -= factor * b[k];
    }
    let mut s = vec![0.0; n];
    for k in (0..n).rev() {
        let mut value = b[k];
        if k + 1 < n {
            value -= rows[k][2] * s[k + 1];
        }
        if k + 2 < n {
            value -= rows[k][3] * s[k + 2];
        }
        s[k] = value / rows[k][1];
    }
    s
}

/// `pchipslopes` of MATLAB's pchip.m (Fritsch and Carlson 1980, with the
/// weighted harmonic mean of Fritsch and Butland 1984 and the shape-
/// preserving three-point ends).
fn pchip_slopes(x: &[f64], y: &[f64]) -> Vec<f64> {
    let n = x.len();
    let h: Vec<f64> = x.windows(2).map(|w| w[1] - w[0]).collect();
    let del: Vec<f64> = (0..n - 1).map(|k| (y[k + 1] - y[k]) / h[k]).collect();
    if n == 2 {
        return vec![del[0]; 2];
    }
    let mut d = vec![0.0; n];
    for k in 0..n - 2 {
        if del[k].signum() * del[k + 1].signum() > 0.0 && del[k] != 0.0 && del[k + 1] != 0.0 {
            let hs = h[k] + h[k + 1];
            let w1 = (h[k] + hs) / (3.0 * hs);
            let w2 = (hs + h[k + 1]) / (3.0 * hs);
            let dmax = del[k].abs().max(del[k + 1].abs());
            let dmin = del[k].abs().min(del[k + 1].abs());
            d[k + 1] = dmin / (w1 * (del[k] / dmax) + w2 * (del[k + 1] / dmax));
        }
    }
    d[0] = pchip_end(h[0], h[1], del[0], del[1]);
    d[n - 1] = pchip_end(h[n - 2], h[n - 3], del[n - 2], del[n - 3]);
    d
}

fn pchip_end(h1: f64, h2: f64, del1: f64, del2: f64) -> f64 {
    let d = ((2.0 * h1 + h2) * del1 - h1 * del2) / (h1 + h2);
    let sign = |v: f64| {
        if v > 0.0 {
            1
        } else if v < 0.0 {
            -1
        } else {
            0
        }
    };
    if sign(d) != sign(del1) {
        0.0
    } else if sign(del1) != sign(del2) && d.abs() > (3.0 * del1).abs() {
        3.0 * del1
    } else {
        d
    }
}

// ---- augmentation (patworks.augmentation.FractionalShift): MATLAB
// `spline(x, y, q)` at points inside the knots, in any order.

/// MATLAB `spline(x, y, q)` (not-a-knot) for ascending knots `x` (at least
/// two) and query points `q` with `x[0] <= q <= x[n-1]`, in any order. A
/// point outside the knots is evaluated on the end piece (as `ppval`
/// extrapolates).
pub fn spline_at(x: &[f64], y: &[f64], q: &[f64]) -> Vec<f64> {
    let n = x.len();
    debug_assert!(n >= 2 && y.len() == n);
    let d = spline_slopes(x, y);
    q.iter()
        .map(|&v| {
            let k = x.partition_point(|&knot| knot <= v).clamp(1, n - 1) - 1;
            let h = x[k + 1] - x[k];
            let t = v - x[k];
            let delta = (y[k + 1] - y[k]) / h;
            let c2 = (3.0 * delta - 2.0 * d[k] - d[k + 1]) / h;
            let c3 = (d[k] - 2.0 * delta + d[k + 1]) / (h * h);
            ((c3 * t + c2) * t + d[k]) * t + y[k]
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(method: Method, common: &[f64], x: &[f64], axis: &[f64], cols: usize) -> Vec<f64> {
        let interp = Interpolator::new(
            common.to_vec(),
            method,
            Fill::Value(f64::NAN),
            Fill::Value(f64::NAN),
        )
        .unwrap();
        let m = Mat::new(x.len() / cols, cols, x.to_vec()).unwrap();
        interp.transform(&m, axis).unwrap().data
    }

    #[test]
    fn tridiagonal_matches_dense_solution() {
        // [4 1 0; 1 4 1; 0 1 4] x = [5 6 5] -> x = 1.
        let s = solve_tridiagonal(
            vec![0., 1., 1.],
            vec![4., 4., 4.],
            vec![1., 1., 0.],
            vec![5., 6., 5.],
        );
        for v in s {
            assert!((v - 1.0).abs() < 1e-15);
        }
        // Pivoting: the first diagonal entry is zero.
        let s = solve_tridiagonal(
            vec![0., 1., 1.],
            vec![0., 1., 2.],
            vec![1., 1., 0.],
            vec![2., 3., 3.],
        );
        // x2 = 2 (row 0), x1 + x2 + x3 = 3, x2 + 2 x3 = 3 -> x3 = 0.5, x1 = 0.5.
        assert!(
            (s[0] - 0.5).abs() < 1e-15 && (s[1] - 2.0).abs() < 1e-15 && (s[2] - 0.5).abs() < 1e-15
        );
    }

    #[test]
    fn cubic_reproduces_a_cubic_polynomial() {
        let axis: Vec<f64> = (0..7).map(|k| k as f64 * 0.7 - 1.0).collect();
        let f = |t: f64| 0.3 * t * t * t - t * t + 2.0 * t - 0.5;
        let y: Vec<f64> = axis.iter().map(|&t| f(t)).collect();
        let grid: Vec<f64> = (0..20).map(|k| -1.0 + k as f64 * 0.2).collect();
        let out = run(Method::Cubic, &grid, &y, &axis, 7);
        for (q, v) in grid.iter().zip(out) {
            assert!((v - f(*q)).abs() < 1e-12, "{q}: {v} vs {}", f(*q));
        }
    }
}

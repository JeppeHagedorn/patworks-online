//! Leading singular triplets of a large matrix by block Golub-Kahan-Lanczos
//! bidiagonalisation, for PCA with few components.
//!
//! `topsvd` forms the cross-product on the smaller side and tridiagonalises
//! it: O(k^2 l + k^3) work (k, l the smaller and larger dimension) whatever
//! the number of components. A Krylov method needs only products with `A` and
//! `A'`, a few blocks of them when the leading singular values stand out from
//! the rest, as they do in spectra. This route:
//!
//! 1. transposes a tall matrix, so that the long Krylov vectors lie along
//!    the larger dimension (a non-square matrix and its transpose give the
//!    same result; a square one is taken as it is, so that it and its
//!    transpose agree only to rounding);
//! 2. starts from a pseudo-random orthonormal block `P_1` of `b` columns,
//!    drawn from a counter-based non-linear stream keyed by a digest of the
//!    data (so that no fixed matrix, and no lattice relation of a linear
//!    generator, can hide a leading singular vector from it; see the threat
//!    model below), `b` above the number of components so that a singular value of multiplicity up to `b` is found with all its
//!    vectors, and alternates `A P_j` and `A' Q_j`, each block made orthogonal
//!    to all earlier ones on its side (classical Gram-Schmidt twice, column by
//!    column: full reorthogonalisation). The product with `A` and `A'`
//!    separately, never with `A' A`, keeps the error at `eps * ||A||` rather
//!    than `eps * ||A||^2 / s`.
//! 3. After every block, the singular values of the small projection
//!    `B = Q' A P` give Ritz values and, from the last block's coefficients,
//!    the residual norms of the Ritz triplets at no further cost. It stops when
//!    the `keep` leading residuals are at rounding level and the next one is
//!    well inside the gap at the cut. It counts its work as it goes (the small
//!    SVDs by their actual sweeps) and gives up when the next block would take
//!    it past its allowance, or early when the rates at which the residuals
//!    fall say it would (as for a flat spectrum at the cut, where Krylov
//!    spaces converge slowly). A direction that vanishes on orthogonalisation
//!    (an invariant subspace, as for rank-deficient data) is replaced by a
//!    fresh one.
//! 4. Finishes with a Rayleigh-Ritz step on `A` itself, as `topsvd` does: a
//!    one-sided Jacobi SVD of the thin `A' U` on the smaller side's Ritz
//!    vectors, then the true residuals `||A v_i - s_i u_i||` of the
//!    `keep + 1` leading triplets, which the caller turns into an error bound
//!    (see `pca::decompose`).
//!
//! Deterministic: the start block depends only on the data's bits, and the
//! arithmetic is sequential.
//!
//! Threat model. A Krylov space never finds a singular triplet its start
//! block misses. The block (and the probe of the caller's check) come from a
//! 64-bit non-cryptographic digest of the data, so for data not constructed
//! against this implementation a miss needs an overlap below about 1e-15
//! (probability about 1e-28 per matrix). The digest is invertible, though:
//! data deliberately built against it can choose the digest, and so the start
//! block and probe, and hide its leading singular vector from both, with a
//! small reported error bound (tests/fixtures/krylov_attack_128x200.bin).
//! `pca::Solver::Full` is the route for certified results.

use crate::matrix::{dot, Mat};

pub struct KrylovSvd {
    /// m x keep left singular vectors (columns).
    pub u: Mat,
    /// The keep largest singular values, descending.
    pub s: Vec<f64>,
    /// n x keep right singular vectors (columns).
    pub v: Mat,
    /// Ritz value after the kept ones (0 when keep = min(rows, cols)).
    pub next: f64,
    /// True residual norms of the `keep + 1` (or `keep`) leading triplets
    /// after the final Rayleigh-Ritz step on `A`.
    pub residuals: Vec<f64>,
    /// Whether the Lanczos residual estimates met the stopping rule within the
    /// work allowance.
    pub converged: bool,
    /// Columns of the right Krylov basis used.
    pub dimension: usize,
    /// The digest of the data that keyed the start block (it keys the
    /// caller's check too, in another domain; see `pca::decompose`).
    pub key: u64,
}

/// Residual estimates of the kept triplets must reach this, relative to s_1.
const STOP_RESIDUAL: f64 = 4.0 * f64::EPSILON;
/// The next triplet's residual estimate must be this small a share of the
/// gap at the cut. It only places the next singular value for the error
/// bound, which then allows for the next triplet's true residual as well.
const STOP_NEXT_SHARE: f64 = 0.05;
/// Give up when the projected work exceeds the allowance by this factor.
const ABANDON: f64 = 1.25;

/// Block size for `keep` components: `keep + 1`. A singular value repeated
/// more often than the block is wide is found only `block` times, so with
/// `block > keep` such a value at the cut shows up as a zero gap there, and the
/// caller falls back to an exact route. Wider blocks converge in about the same
/// number of products (measured, examples/pca_routes.rs).
pub fn block_size(keep: usize) -> usize {
    keep + 1
}

/// Approximate multiply-adds of the route on an m x n matrix with Krylov
/// spaces of `dimension` columns, when the small SVDs converge in a few
/// sweeps: the products with `A` and `A'`, the reorthogonalisation and the
/// small SVDs (one per block). The route itself counts the work it does,
/// sweeps included (`svd_krylov`).
pub fn cost(m: usize, n: usize, block: usize, dimension: usize) -> f64 {
    let (m, n, b, d) = (m as f64, n as f64, block as f64, dimension as f64);
    2.0 * m * n * d + 2.0 * (m + n) * d * d + 3.0 * d * d * d * d / b
}

/// The `keep` leading singular triplets of `a` (`1 <= keep <= min(rows,
/// cols)`) for at most `allowed` multiply-adds of work (as counted by the
/// route: products, reorthogonalisation, small SVDs by their actual sweeps
/// and the final step), or `None` when the stopping rule is not met within
/// that allowance, or will not be, judged from the rate at which the
/// residual estimates fall.
pub fn svd_krylov(a: &Mat, keep: usize, allowed: f64) -> Option<KrylovSvd> {
    let out = svd_krylov_with(a, keep, block_size(keep), allowed, false);
    if out.converged {
        Some(out)
    } else {
        None
    }
}

/// As `svd_krylov`, with a chosen block size; with `finish_anyway` the
/// triplets are returned (with `converged: false`) when the allowance is
/// spent.
///
/// A tall matrix is transposed first, so that a non-square `a` and `a'`
/// give the same triplets, bit for bit: the iteration runs with its long
/// vectors on the side of the larger dimension, where its true residuals are
/// at rounding level. (A square matrix is not transposed: it and its
/// transpose agree to rounding and may take different routes.)
#[doc(hidden)]
pub fn svd_krylov_with(
    a: &Mat,
    keep: usize,
    block: usize,
    allowed: f64,
    finish_anyway: bool,
) -> KrylovSvd {
    if a.rows > a.cols {
        let mut out = svd_krylov_wide(&transpose(a), keep, block, allowed, finish_anyway);
        std::mem::swap(&mut out.u, &mut out.v);
        return out;
    }
    svd_krylov_wide(a, keep, block, allowed, finish_anyway)
}

/// `a'`, by tiles.
fn transpose(a: &Mat) -> Mat {
    let (m, n) = (a.rows, a.cols);
    let mut out = Mat::zeros(n, m);
    const TILE: usize = 32;
    for i0 in (0..m).step_by(TILE) {
        for j0 in (0..n).step_by(TILE) {
            for i in i0..(i0 + TILE).min(m) {
                for j in j0..(j0 + TILE).min(n) {
                    out.data[j * m + i] = a.data[i * n + j];
                }
            }
        }
    }
    out
}

/// A 64-bit digest of every value's bits (four interleaved lanes of a
/// multiply-xorshift mix), which keys the start block: the start then
/// depends on the data, so that no fixed matrix has its leading singular
/// vectors orthogonal to it. Not cryptographic, and invertible: see the
/// module's threat model.
pub(crate) fn digest(values: &[f64]) -> u64 {
    let mix = |h: u64, x: f64| {
        let h = (h ^ x.to_bits()).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        h ^ (h >> 29)
    };
    let mut lanes = [
        0x243F_6A88_85A3_08D3u64,
        0x1319_8A2E_0370_7344,
        0xA409_3822_299F_31D0,
        0x082E_FA98_EC4E_6C89,
    ];
    let chunks = values.chunks_exact(4);
    let tail = chunks.remainder();
    for chunk in chunks {
        for (lane, x) in lanes.iter_mut().zip(chunk) {
            *lane = mix(*lane, *x);
        }
    }
    for x in tail {
        lanes[0] = mix(lanes[0], *x);
    }
    let mut h = values.len() as u64;
    for lane in lanes {
        h = mix(h ^ lane, 0.0);
        h = h.wrapping_mul(0xD1B5_4A32_D192_ED03) ^ (h >> 31);
    }
    h
}

fn svd_krylov_wide(
    a: &Mat,
    keep: usize,
    block: usize,
    allowed: f64,
    finish_anyway: bool,
) -> KrylovSvd {
    let (m, n) = (a.rows, a.cols);
    let short = m.min(n);
    let keep = keep.clamp(1, short);
    let want = (keep + 1).min(short);
    let block = block.clamp(want, short);
    let (mf, nf, bf) = (m as f64, n as f64, block as f64);

    let frobenius = a.data.iter().map(|x| x * x).sum::<f64>().sqrt();
    // A new direction this short after orthogonalisation is rounding noise:
    // the space is (numerically) invariant and a fresh direction is taken.
    let deflate = 16.0 * f64::EPSILON * frobenius;
    let key = digest(&a.data);
    let mut random = Stream::new(key, DOMAIN_START);

    // Work counted so far (multiply-adds, weighted as below), from the
    // digest and norm passes on. The allowance bounds the iteration, which is
    // all a failed attempt costs; the final step (about (3 keep + 2) m n) is
    // paid only on success.
    let mut spent = 2.0 * mf * nf;

    // Right basis P (length n), left basis Q (length m), and the columns of
    // B = Q' A P (column c: coefficients of A p_c on q_0..).
    let mut p_basis: Vec<Vec<f64>> = Vec::new();
    let mut q_basis: Vec<Vec<f64>> = Vec::new();
    let mut b_columns: Vec<Vec<f64>> = Vec::new();
    let start: Vec<Vec<f64>> = (0..block)
        .map(|_| (0..n).map(|_| random.next() - 0.5).collect())
        .collect();
    orthonormalise(start, &mut p_basis, 0.0, &mut random);

    let mut history: Vec<(f64, f64)> = Vec::new();
    let mut previous: Option<Ritz> = None;
    loop {
        let first = q_basis.len();
        // Q block from A P_j, orthogonal to all earlier Q columns.
        let y = multiply(a, &p_basis[first..first + block]);
        let coefficients = orthonormalise(y, &mut q_basis, deflate, &mut random);
        b_columns.extend(coefficients);
        let dimension = q_basis.len();
        // P block from A' Q_j, orthogonal to all earlier P columns. Its
        // coefficients M on the new P columns give the residual estimates.
        let p_before = p_basis.len();
        let z = multiply_transposed(a, &q_basis[first..dimension]);
        let z_coefficients = orthonormalise(z, &mut p_basis, deflate, &mut random);
        let added = p_basis.len() - p_before;

        // Ritz triplets of B (dimension x dimension): B = X diag(theta) Y'.
        let (ritz_triplets, sweeps) = ritz(&b_columns, dimension, previous.take());
        let (left, theta, right) = ritz_triplets;
        let d = dimension as f64;
        // Weighted by their measured speed next to the cross-product route's
        // (on matrices of a few hundred rows, where that route is fastest):
        // the short vectors of reorthogonalisation and the small SVD run at
        // about half the speed of the products.
        let products = 1.25 * 2.0 * mf * nf * bf;
        let orthogonalisation = 2.0 * 4.0 * bf * (mf * (d - bf) + nf * d);
        let small = 1.5 * 2.5 * sweeps as f64 * d * d * d;
        spent += products + orthogonalisation + small;

        // A' Q x_i - theta_i P y_i = P_new M x_i(last block): the residual of
        // Ritz triplet i is || M x_i(last block) ||.
        let estimate = |i: usize| -> f64 {
            (0..added)
                .map(|r| {
                    z_coefficients
                        .iter()
                        .enumerate()
                        .map(|(c, column)| {
                            column.get(p_before + r).copied().unwrap_or(0.0) * left[i][first + c]
                        })
                        .sum::<f64>()
                        .powi(2)
                })
                .sum::<f64>()
                .sqrt()
        };
        let scale = theta[0].max(f64::MIN_POSITIVE);
        // Both stopping measures as multiples of their thresholds (done at 1).
        let worst = (0..keep).map(&estimate).fold(0.0, f64::max) / scale / STOP_RESIDUAL;
        let next = if want == keep {
            0.0
        } else {
            estimate(keep) / (STOP_NEXT_SHARE * (theta[keep - 1] - theta[keep]).max(0.0))
        };
        let converged = worst <= 1.0 && next <= 1.0;

        // Work of the next block: its products, and reorthogonalisation and
        // small SVD grown with the dimension.
        let grow = (d + bf) / d;
        let next_block = products + orthogonalisation * grow + small * grow * grow * grow;
        // From the third block on, project the blocks both measures need at
        // their rates of decrease over the last two blocks (one block's rate
        // is erratic while the Ritz values still move); give up early when
        // the work they imply is well beyond the allowance.
        history.push((worst, next));
        let hopeless = history.len() >= 3 && {
            let (earlier_worst, earlier_next) = history[history.len() - 3];
            let needed = |now: f64, earlier: f64| -> f64 {
                let rate = (now / earlier).sqrt();
                if now <= 1.0 {
                    0.0
                } else if rate < 1.0 {
                    (now.ln() / -rate.ln()).ceil()
                } else {
                    f64::INFINITY
                }
            };
            let blocks = needed(worst, earlier_worst).max(needed(next, earlier_next));
            spent + blocks * next_block > ABANDON * allowed
        };
        let full = spent + next_block > allowed
            || dimension + block > short
            || p_basis.len() < dimension + block;
        if converged || hopeless || full {
            if !converged && !finish_anyway {
                return KrylovSvd {
                    u: Mat::zeros(m, 0),
                    s: Vec::new(),
                    v: Mat::zeros(n, 0),
                    next: 0.0,
                    residuals: Vec::new(),
                    converged,
                    dimension,
                    key,
                };
            }
            let mut out = finish(a, keep, want, &q_basis, &left, converged, dimension);
            out.key = key;
            return out;
        }
        previous = Some((left, theta, right));
    }
}

type Ritz = (Vec<Vec<f64>>, Vec<f64>, Vec<Vec<f64>>);

/// The SVD of the upper triangular `B = [B_old C; 0 L]` (columns given, each
/// as long as its nonzero part), by one-sided Jacobi. With the SVD
/// `B_old = X Theta Y'` of the previous block, Jacobi runs on
/// `diag(X, I)' B diag(Y, I) = [Theta X'C; 0 L]` instead: the same column
/// inner products, and mostly diagonal already, so that it needs far fewer
/// sweeps.
fn ritz(b_columns: &[Vec<f64>], dimension: usize, previous: Option<Ritz>) -> (Ritz, usize) {
    let full = |column: &Vec<f64>| {
        let mut out = column.clone();
        out.resize(dimension, 0.0);
        out
    };
    // A zero left vector (a zero Ritz value) would make the transformation
    // singular: start afresh then.
    let usable = previous.filter(|(left, _, _)| left.iter().all(|x| x.iter().any(|v| *v != 0.0)));
    let Some((x_old, theta_old, y_old)) = usable else {
        let (left, theta, right, sweeps) =
            crate::svd::jacobi(b_columns.iter().map(full).collect(), dimension);
        return ((left, theta, right), sweeps);
    };
    let old = theta_old.len();
    let mut columns: Vec<Vec<f64>> = Vec::with_capacity(dimension);
    for (i, t) in theta_old.iter().enumerate() {
        let mut column = vec![0.0; dimension];
        column[i] = *t;
        columns.push(column);
    }
    for column in &b_columns[old..] {
        let column = full(column);
        let mut out = vec![0.0; dimension];
        for (o, x) in out.iter_mut().zip(&x_old) {
            *o = dot(x, &column[..old]);
        }
        out[old..].copy_from_slice(&column[old..]);
        columns.push(out);
    }
    let (left, theta, right, sweeps) = crate::svd::jacobi(columns, dimension);
    let back = |basis: &[Vec<f64>], vectors: Vec<Vec<f64>>| -> Vec<Vec<f64>> {
        vectors
            .into_iter()
            .map(|z| {
                let mut out = vec![0.0; dimension];
                for (b, c) in basis.iter().zip(&z[..old]) {
                    if *c != 0.0 {
                        for (o, x) in out.iter_mut().zip(b) {
                            *o += c * x;
                        }
                    }
                }
                out[old..].copy_from_slice(&z[old..]);
                out
            })
            .collect()
    };
    ((back(&x_old, left), theta, back(&y_old, right)), sweeps + 1)
}

fn finish(
    a: &Mat,
    keep: usize,
    want: usize,
    q_basis: &[Vec<f64>],
    left: &[Vec<f64>],
    converged: bool,
    dimension: usize,
) -> KrylovSvd {
    let (m, n) = (a.rows, a.cols);
    let combine = |basis: &[Vec<f64>], coordinates: &[f64], length: usize| -> Vec<f64> {
        let mut out = vec![0.0; length];
        for (b, c) in basis.iter().zip(coordinates) {
            if *c != 0.0 {
                for (o, x) in out.iter_mut().zip(b) {
                    *o += c * x;
                }
            }
        }
        out
    };
    // Ritz vectors on the smaller side (m <= n here), W = A' U on the larger,
    // its one-sided Jacobi SVD, then the true residuals ||A v_i - s_i u_i||.
    let u: Vec<Vec<f64>> = (0..want).map(|i| combine(q_basis, &left[i], m)).collect();
    let w = multiply_transposed(a, &u);
    let (v, s, rotations, _) = crate::svd::jacobi(w, n);
    let u: Vec<Vec<f64>> = rotations.iter().map(|z| combine(&u, z, m)).collect();
    let av = multiply(a, &v);
    let residuals = residual_norms(&av, &u, &s);
    let next = if want > keep { s[keep] } else { 0.0 };
    KrylovSvd {
        u: Mat::from_columns(m, &u[..keep]),
        s: s[..keep].to_vec(),
        v: Mat::from_columns(n, &v[..keep]),
        next,
        residuals,
        converged,
        dimension,
        key: 0,
    }
}

/// `|| image_i - s_i * vector_i ||` for each column.
fn residual_norms(image: &[Vec<f64>], vectors: &[Vec<f64>], s: &[f64]) -> Vec<f64> {
    image
        .iter()
        .zip(vectors)
        .zip(s)
        .map(|((x, y), s)| {
            x.iter()
                .zip(y)
                .map(|(x, y)| (x - s * y) * (x - s * y))
                .sum::<f64>()
                .sqrt()
        })
        .collect()
}

/// Columns `A x_c` (length rows) for columns `x_c` of length cols. Packs the
/// columns four at a time and takes two rows at once, so that every value of
/// `A` read feeds eight products.
fn multiply(a: &Mat, x: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let (m, n) = (a.rows, a.cols);
    let panels = pack(x, n);
    let mut out = vec![vec![0.0; m]; x.len()];
    let mut i = 0;
    while i < m {
        let pair = i + 1 < m;
        let r0 = a.row(i);
        let r1 = if pair { a.row(i + 1) } else { r0 };
        for (g, panel) in panels.iter().enumerate() {
            let (mut s0, mut s1) = ([0.0f64; 4], [0.0f64; 4]);
            for ((x4, a0), a1) in panel.chunks_exact(4).zip(r0).zip(r1) {
                for t in 0..4 {
                    s0[t] += a0 * x4[t];
                    s1[t] += a1 * x4[t];
                }
            }
            for t in 0..4.min(x.len() - 4 * g) {
                out[4 * g + t][i] = s0[t];
                if pair {
                    out[4 * g + t][i + 1] = s1[t];
                }
            }
        }
        i += 2;
    }
    out
}

/// Columns `A' y_c` (length cols) for columns `y_c` of length rows, as
/// `multiply`: four columns of the result at a time, two rows at once.
fn multiply_transposed(a: &Mat, y: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let (m, n) = (a.rows, a.cols);
    let groups = y.len().div_ceil(4);
    let mut panels = vec![vec![0.0; 4 * n]; groups];
    let weight = |c: usize, i: usize| if c < y.len() && i < m { y[c][i] } else { 0.0 };
    let mut i = 0;
    while i < m {
        // Four rows at once; rows past the end repeat row i with zero weights.
        let row = |r: usize| if i + r < m { a.row(i + r) } else { a.row(i) };
        let (r0, r1, r2, r3) = (row(0), row(1), row(2), row(3));
        for (g, panel) in panels.iter_mut().enumerate() {
            let mut w = [[0.0f64; 4]; 4];
            for (r, wr) in w.iter_mut().enumerate() {
                for (t, x) in wr.iter_mut().enumerate() {
                    *x = weight(4 * g + t, i + r);
                }
            }
            let [w0, w1, w2, w3] = w;
            for ((z4, (a0, a1)), (a2, a3)) in panel
                .chunks_exact_mut(4)
                .zip(r0.iter().zip(r1))
                .zip(r2.iter().zip(r3))
            {
                for t in 0..4 {
                    z4[t] += (a0 * w0[t] + a1 * w1[t]) + (a2 * w2[t] + a3 * w3[t]);
                }
            }
        }
        i += 4;
    }
    unpack(&panels, y.len(), n)
}

/// Columns of length `n`, four at a time, interleaved: `panel[4 j + t]` is
/// entry j of column `4 g + t` (zero past the last column).
fn pack(columns: &[Vec<f64>], n: usize) -> Vec<Vec<f64>> {
    (0..columns.len().div_ceil(4))
        .map(|g| {
            let mut panel = vec![0.0; 4 * n];
            for t in 0..4.min(columns.len() - 4 * g) {
                for (j, value) in columns[4 * g + t].iter().enumerate() {
                    panel[4 * j + t] = *value;
                }
            }
            panel
        })
        .collect()
}

fn unpack(panels: &[Vec<f64>], count: usize, n: usize) -> Vec<Vec<f64>> {
    (0..count)
        .map(|c| (0..n).map(|j| panels[c / 4][4 * j + c % 4]).collect())
        .collect()
}

/// Appends the columns of `block`, made orthonormal to `basis` and to each
/// other, to `basis`; returns each column's coefficients on the basis as it
/// grows (column c: entries for the old basis and the block columns up to c).
/// A column whose new direction is shorter than `deflate` is replaced by a
/// fresh pseudo-random direction with a zero coefficient. Stops adding when
/// the basis spans the whole space.
fn orthonormalise(
    block: Vec<Vec<f64>>,
    basis: &mut Vec<Vec<f64>>,
    deflate: f64,
    random: &mut Stream,
) -> Vec<Vec<f64>> {
    let mut coefficients = Vec::with_capacity(block.len());
    for mut y in block {
        let length = y.len();
        if basis.len() >= length {
            break;
        }
        let mut h = vec![0.0; basis.len() + 1];
        let mut norm = dot(&y, &y).sqrt();
        let mut accepted = false;
        for _ in 0..3 {
            project_out(&mut y, basis, &mut h);
            let after = dot(&y, &y).sqrt();
            let enough = after >= 0.5 * norm;
            norm = after;
            if enough {
                accepted = true;
                break;
            }
        }
        if accepted && norm > deflate && norm.is_finite() {
            y.iter_mut().for_each(|x| *x /= norm);
            *h.last_mut().unwrap() = norm;
        } else {
            // Invariant subspace: continue with a fresh direction.
            *h.last_mut().unwrap() = 0.0;
            let mut fresh: Vec<f64> = (0..length).map(|_| random.next() - 0.5).collect();
            let mut scratch = vec![0.0; basis.len() + 1];
            for _ in 0..2 {
                project_out(&mut fresh, basis, &mut scratch);
            }
            let size = dot(&fresh, &fresh).sqrt();
            fresh.iter_mut().for_each(|x| *x /= size);
            y = fresh;
        }
        basis.push(y);
        coefficients.push(h);
    }
    coefficients
}

/// y -= Q (Q' y), classical Gram-Schmidt; adds the coefficients to `h`.
fn project_out(y: &mut [f64], basis: &[Vec<f64>], h: &mut [f64]) {
    let projections: Vec<f64> = basis.iter().map(|q| dot(q, y)).collect();
    for ((q, c), hc) in basis.iter().zip(&projections).zip(h.iter_mut()) {
        *hc += c;
        for (x, qx) in y.iter_mut().zip(q) {
            *x -= c * qx;
        }
    }
}

/// Domain separation of the streams drawn from one key.
pub(crate) const DOMAIN_START: u64 = 0x5354_4152_545F_424C;
pub(crate) const DOMAIN_CHECK: u64 = 0x4348_4543_4B5F_5645;

/// splitmix64's finaliser: xor-shifts and odd multiplications, a bijection
/// of 64-bit words with full avalanche.
fn mix64(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// Pseudo-random doubles in [0, 1), counter-based: value i of a stream is
/// two rounds of `mix64` over the key, the domain and i. Unlike a linear
/// congruential generator, whose consecutive outputs satisfy short integer
/// relations (so that a vector built from such a relation is orthogonal to
/// every start block it draws, whatever the seed), the outputs have no
/// linear structure to exploit. Deterministic, the same native and in
/// WebAssembly.
pub(crate) struct Stream {
    key: u64,
    count: u64,
}

impl Stream {
    pub(crate) fn new(key: u64, domain: u64) -> Self {
        Stream {
            key: mix64(key ^ mix64(domain)),
            count: 0,
        }
    }

    pub(crate) fn next(&mut self) -> f64 {
        self.count += 1;
        let z = mix64(self.key ^ self.count.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let z = mix64(z ^ self.key.rotate_left(29));
        (z >> 11) as f64 / (1u64 << 53) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::svd::svd_econ;

    fn pseudo_random(rows: usize, cols: usize, seed: u64) -> Mat {
        let mut state = seed;
        let data = (0..rows * cols)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                ((state >> 11) as f64 / (1u64 << 53) as f64) - 0.5
            })
            .collect();
        Mat::new(rows, cols, data).unwrap()
    }

    /// Low-rank signal plus noise: distinct leading singular values.
    fn structured(rows: usize, cols: usize, seed: u64) -> Mat {
        let noise = pseudo_random(rows, cols, seed);
        let factors = pseudo_random(rows, 4, seed + 1);
        let loadings = pseudo_random(4, cols, seed + 2);
        let mut data = noise.data.iter().map(|v| 0.01 * v).collect::<Vec<_>>();
        for i in 0..rows {
            for j in 0..cols {
                for c in 0..4 {
                    data[i * cols + j] +=
                        (8.0 - 2.0 * c as f64) * factors.get(i, c) * loadings.get(c, j);
                }
            }
        }
        Mat::new(rows, cols, data).unwrap()
    }

    fn agrees(a: &Mat, keep: usize) {
        let found = svd_krylov(a, keep, f64::INFINITY).expect("converges");
        let full = svd_econ(a);
        for c in 0..keep {
            let rel = (found.s[c] - full.s[c]).abs() / full.s[0];
            assert!(
                rel < 1e-13,
                "singular value {c}: {} vs {}",
                found.s[c],
                full.s[c]
            );
            let sign = dot(&found.v.column(c), &full.v.column(c)).signum();
            for (x, y) in found.v.column(c).iter().zip(full.v.column(c)) {
                assert!((x - sign * y).abs() < 1e-11, "right vector {c}");
            }
            for (x, y) in found.u.column(c).iter().zip(full.u.column(c)) {
                assert!((x - sign * y).abs() < 1e-11, "left vector {c}");
            }
        }
        for r in &found.residuals {
            assert!(*r < 1e-13 * found.s[0]);
        }
        assert!((found.next - full.s[keep]).abs() < 1e-12 * full.s[0]);
    }

    #[test]
    fn matches_the_exact_svd_wide_and_tall() {
        agrees(&structured(60, 180, 7), 3);
        agrees(&structured(180, 60, 8), 3);
        agrees(&structured(80, 200, 9), 1);
    }

    #[test]
    fn is_deterministic() {
        let a = structured(70, 150, 3);
        let (x, y) = (
            svd_krylov(&a, 3, f64::INFINITY).unwrap(),
            svd_krylov(&a, 3, f64::INFINITY).unwrap(),
        );
        assert_eq!(x.s, y.s);
        assert_eq!(x.u, y.u);
        assert_eq!(x.v, y.v);
    }

    #[test]
    fn repeated_singular_values_give_an_orthonormal_basis() {
        // s_1 = s_2 = s_3 = 1 exactly, then a gap: the block (keep + 1 wide)
        // holds the whole repeated space.
        let (rows, cols) = (60, 150);
        let u = svd_econ(&pseudo_random(rows, 5, 21)).u;
        let v = svd_econ(&pseudo_random(cols, 5, 22)).u;
        let values = [1.0, 1.0, 1.0, 0.1, 0.01];
        let mut data = vec![0.0; rows * cols];
        for i in 0..rows {
            for j in 0..cols {
                data[i * cols + j] = (0..5).map(|c| u.get(i, c) * values[c] * v.get(j, c)).sum();
            }
        }
        let a = Mat::new(rows, cols, data).unwrap();
        let found = svd_krylov(&a, 3, f64::INFINITY).expect("converges");
        for c in 0..3 {
            assert!((found.s[c] - 1.0).abs() < 1e-14);
            for d in 0..3 {
                let expected = if c == d { 1.0 } else { 0.0 };
                assert!((dot(&found.v.column(c), &found.v.column(d)) - expected).abs() < 1e-13);
                assert!((dot(&found.u.column(c), &found.u.column(d)) - expected).abs() < 1e-13);
            }
        }
        // The kept part reproduces the leading block U_3 U_3' A.
        for i in 0..rows {
            for j in 0..cols {
                let kept: f64 = (0..3)
                    .map(|c| found.u.get(i, c) * found.s[c] * found.v.get(j, c))
                    .sum();
                let exact: f64 = (0..3).map(|c| u.get(i, c) * v.get(j, c)).sum();
                assert!((kept - exact).abs() < 1e-13);
            }
        }
        assert!((found.next - 0.1).abs() < 1e-14);
    }

    #[test]
    fn rank_deficient_input_terminates() {
        // Rank 2: the block finds the whole range at once and continues with
        // fresh directions.
        let f = pseudo_random(50, 2, 31);
        let l = pseudo_random(2, 120, 32);
        let mut data = vec![0.0; 50 * 120];
        for i in 0..50 {
            for j in 0..120 {
                data[i * 120 + j] = 3.0 * f.get(i, 0) * l.get(0, j) + f.get(i, 1) * l.get(1, j);
            }
        }
        let a = Mat::new(50, 120, data).unwrap();
        let full = svd_econ(&a);
        let found = svd_krylov(&a, 2, f64::INFINITY).expect("converges");
        for c in 0..2 {
            assert!((found.s[c] - full.s[c]).abs() < 1e-13 * full.s[0]);
        }
        assert!(found.next < 1e-13 * full.s[0]);
        // Asking for more components than the rank: the third is zero.
        let found = svd_krylov(&a, 3, f64::INFINITY).expect("converges");
        assert!(found.s[2] < 1e-13 * full.s[0]);
    }

    #[test]
    fn a_small_budget_gives_up() {
        // Uniform noise: a flat spectrum that Krylov spaces resolve slowly.
        let a = pseudo_random(100, 300, 41);
        assert!(svd_krylov(&a, 6, cost(100, 300, 7, 21)).is_none());
    }
}

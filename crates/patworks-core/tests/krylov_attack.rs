//! A matrix built against the Krylov route of `Solver::Auto` (PCA's default
//! here): it chooses the 64-bit digest of the data first, finds by lattice
//! reduction a small integer vector orthogonal to the start block and to the
//! check's probe that this digest implies, puts the leading singular value
//! (10.1) on that vector, and sets one tiny entry (absorbed by its column's
//! mean) so that the centred data has the chosen digest. The digest is not
//! cryptographic, so any such deterministic route can be defeated by data
//! made against it; `Solver::Full` (PATworks' "full", the exact SVD) cannot.
//!
//! The fixture, 128 x 200 row-major little-endian doubles after two u64
//! (rows, columns), was made by the review's attack_inv.py (fpylll's BKZ)
//! against commit 937d301; its other singular values are 10, 2.5, 0.625,
//! 0.15625 and a tail near 1e-4.

use patworks_core::{Mat, Pca, PcaSolver};

fn fixture() -> Mat {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/krylov_attack_128x200.bin"
    );
    let bytes = std::fs::read(path).unwrap();
    let rows = u64::from_le_bytes(bytes[0..8].try_into().unwrap()) as usize;
    let cols = u64::from_le_bytes(bytes[8..16].try_into().unwrap()) as usize;
    let data: Vec<f64> = bytes[16..]
        .chunks_exact(8)
        .map(|c| f64::from_le_bytes(c.try_into().unwrap()))
        .collect();
    Mat::new(rows, cols, data).unwrap()
}

#[test]
fn the_full_solver_finds_the_hidden_leading_singular_value() {
    let x = fixture();
    let full = Pca::fit_with(&x, Some(1), PcaSolver::Full).unwrap();
    assert!(
        (full.singular_values[0] - 10.1).abs() < 1e-9,
        "{}",
        full.singular_values[0]
    );
    // The attack's leading loading lies on every fourth column (the vector
    // hidden from the start block).
    let loading = full.components.row(0);
    let hidden: f64 = (0..196).step_by(4).map(|j| loading[j] * loading[j]).sum();
    assert!(hidden > 1.0 - 1e-9, "{hidden}");
}

#[test]
fn the_auto_solver_is_documented_to_be_foolable_here() {
    // Stable statements only: Auto's value is a Ritz value, never above the
    // exact one, and it is one of the two leading singular values. (At
    // 937d301 and since, Auto returns about 10.0000000003: it misses 10.1
    // with an error bound near 1e-15. Use Solver::Full for certified work.)
    let x = fixture();
    let full = Pca::fit_with(&x, Some(1), PcaSolver::Full).unwrap();
    let auto = Pca::fit(&x, Some(1)).unwrap();
    let (s, exact) = (auto.singular_values[0], full.singular_values[0]);
    assert!(s <= exact * (1.0 + 1e-12), "{s} vs {exact}");
    assert!((s - exact).abs() < 1e-9 || (s - 10.0).abs() < 1e-6, "{s}");
}

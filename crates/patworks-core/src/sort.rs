//! The crate's sorts. Sort through these and nothing else.
//!
//! Every standard-library sort called with its own closure is a separate
//! monomorphised copy of driftsort or ipnsort: 3–7 kB of WebAssembly each,
//! about 38 kB of the module before these helpers existed. Each helper here
//! is one copy, shared by every caller. `tests/one_sort.rs` refuses
//! standard-library sort calls anywhere else in `src/` (outside test
//! modules).
//!
//! Stable or unstable: [`sort_f64`] and [`sort_usize`] sort plain values, and
//! values that compare equal are indistinguishable (under `f64::total_cmp`
//! only identical bit patterns are equal), so a stable and an unstable sort
//! give the same result. Sort indices or records whose ties must keep their
//! order with [`sort_indices_by`] or, by `f64` keys, [`sort_by_f64_keys`] /
//! [`order_by_f64_keys`]; both are stable.

use std::cmp::Ordering;

/// Ascending in `f64::total_cmp` order: -NaN, -inf, negatives, -0, +0,
/// positives, +inf, NaN.
pub fn sort_f64(values: &mut [f64]) {
    values.sort_unstable_by(f64::total_cmp);
}

/// Ascending. The same copy of the sort as [`sort_indices_by`]: callers sort
/// at most a few thousand indices once per fit, where a separate copy of the
/// sort would cost more bytes than it saves time.
pub fn sort_usize(values: &mut [usize]) {
    sort_indices_by(values, &mut |a, b| a.cmp(&b));
}

/// Stable sort of `indices` by `compare(a, b)` of two index values: ties keep
/// their order. The comparator is called through a `dyn` reference so that
/// every caller shares one copy of the sort; a per-comparison indirect call
/// is cheap beside the work a comparator does here.
pub fn sort_indices_by(indices: &mut [usize], compare: &mut dyn FnMut(usize, usize) -> Ordering) {
    indices.sort_by(|a, b| compare(*a, *b));
}

/// Stable sort of `indices` by ascending `keys[index]`: equal keys (-0 and
/// 0 too) keep their order, as MATLAB's `sort` and `sortrows` do. A
/// bottom-up merge sort that takes the left run's index unless the right
/// key is strictly smaller (`keys[left] <= keys[right]`); a NaN key compares
/// neither way, so callers pass keys without NaN. No closure, so no
/// monomorphised copy per caller.
pub fn sort_by_f64_keys(indices: &mut [usize], keys: &[f64]) {
    let n = indices.len();
    let mut buffer = indices.to_vec();
    let mut width = 1;
    while width < n {
        let mut start = 0;
        while start < n {
            let middle = (start + width).min(n);
            let end = (start + 2 * width).min(n);
            let (mut i, mut j) = (start, middle);
            for slot in &mut buffer[start..end] {
                let take_left = j >= end || (i < middle && keys[indices[i]] <= keys[indices[j]]);
                if take_left {
                    *slot = indices[i];
                    i += 1;
                } else {
                    *slot = indices[j];
                    j += 1;
                }
            }
            start = end;
        }
        indices.copy_from_slice(&buffer);
        width *= 2;
    }
}

/// The positions `0..keys.len()` in [`sort_by_f64_keys`] order.
pub fn order_by_f64_keys(keys: &[f64]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..keys.len()).collect();
    sort_by_f64_keys(&mut order, keys);
    order
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f64_in_total_order() {
        let mut v = [3.0, -0.0, f64::NAN, 0.0, -1.0, f64::NEG_INFINITY, 2.0];
        sort_f64(&mut v);
        let bits: Vec<u64> = v.iter().map(|x| x.to_bits()).collect();
        let want = [f64::NEG_INFINITY, -1.0, -0.0, 0.0, 2.0, 3.0, f64::NAN];
        assert_eq!(bits, want.iter().map(|x| x.to_bits()).collect::<Vec<_>>());
    }

    #[test]
    fn indices_stable() {
        let keys: [f64; 5] = [1.0, 2.0, 1.0, 2.0, 0.5];
        let mut order: Vec<usize> = (0..5).collect();
        sort_indices_by(&mut order, &mut |a, b| keys[b].total_cmp(&keys[a]));
        assert_eq!(order, [1, 3, 0, 2, 4]);
        let mut u = [3, 1, 2, 1];
        sort_usize(&mut u);
        assert_eq!(u, [1, 1, 2, 3]);
    }

    #[test]
    fn f64_keys_stable() {
        let keys = [3.0, 1.0, 2.0, 1.0, f64::INFINITY, -0.0, 0.0, 2.0];
        assert_eq!(order_by_f64_keys(&keys), vec![5, 6, 1, 3, 2, 7, 0, 4]);
        let mut one = vec![0];
        sort_by_f64_keys(&mut one, &[1.0]);
        assert_eq!(one, vec![0]);
        assert!(order_by_f64_keys(&[]).is_empty());
    }
}

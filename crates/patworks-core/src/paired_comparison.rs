//! Paired comparison of two models' held-out predictions:
//! `+patworks/+metrics/pairedModelComparison.m` (its `groupSummary`,
//! `lossTotals`, `dispersionAndSlope` and `pairedIntervals`).
//!
//! The caller (web/patworks.js) matches the two runs appearance by
//! appearance (same sample, same split); this module scores the matched
//! appearances of one response: per group (all, per specimen, per batch)
//! both models' RMSE, MAE, bias (prediction minus reference), SEP, Syx and
//! slope (weighted as `patworks.metrics` weights them), and the cluster
//! bootstrap of the differences B - A: whole independent units (specimens
//! or batches) drawn with replacement, one multiplicity vector shared by
//! both models, `randi(k, k, 1)` per draw on MATLAB's
//! `RandStream('mt19937ar', 'Seed', s)`, percentile limits by
//! `linearPercentile` (NumPy's linear percentile).

use crate::error::{Error, Result};
use crate::metrics::regression_scores;
use crate::mt19937::Mt19937;

/// One paired held-out prediction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Appearance {
    /// Original sample (row of model A's inputs), for `UniqueSamples`.
    pub sample: usize,
    pub observed: f64,
    pub prediction_a: f64,
    pub prediction_b: f64,
    pub weight: f64,
}

impl Appearance {
    /// Both predictions and the reference finite, positive weight.
    pub fn included(&self) -> bool {
        self.observed.is_finite()
            && self.prediction_a.is_finite()
            && self.prediction_b.is_finite()
            && self.weight > 0.0
    }

    fn missing(&self) -> bool {
        self.observed.is_nan() || self.prediction_a.is_nan() || self.prediction_b.is_nan()
    }
}

/// One row of `Summary`, `BySpecimen` or `ByBatch` (one response).
#[derive(Clone, Debug, PartialEq)]
pub struct GroupSummary {
    pub appearances: usize,
    pub unique_samples: usize,
    pub pairs: usize,
    pub missing_pairs: usize,
    pub zero_weight_pairs: usize,
    pub weight_sum: f64,
    pub rmse: [f64; 2],
    pub mae: [f64; 2],
    pub bias: [f64; 2],
    pub sep: [f64; 2],
    pub syx: [f64; 2],
    pub slope: [f64; 2],
}

/// Weighted sums of the losses of the included appearances of each group:
/// `[sq A, sq B, abs A, abs B, err A, err B]` and the weight.
fn loss_totals(entries: &[Appearance], group: &[usize], count: usize) -> (Vec<[f64; 6]>, Vec<f64>) {
    let mut totals = vec![[0.0; 6]; count];
    let mut weight = vec![0.0; count];
    for (e, &g) in entries.iter().zip(group) {
        if !e.included() {
            continue;
        }
        let ea = e.prediction_a - e.observed;
        let eb = e.prediction_b - e.observed;
        let w = e.weight;
        weight[g] += w;
        let losses = [ea * ea, eb * eb, ea.abs(), eb.abs(), ea, eb];
        for (t, l) in totals[g].iter_mut().zip(losses) {
            *t += w * l;
        }
    }
    (totals, weight)
}

/// `scores` of pairedModelComparison.m: means, square roots of the first two.
fn scores(totals: &[f64; 6], weight: f64) -> [f64; 6] {
    let mut v = [0.0; 6];
    for (o, t) in v.iter_mut().zip(totals) {
        *o = t / weight;
    }
    v[0] = v[0].sqrt();
    v[1] = v[1].sqrt();
    v
}

/// `groupSummary` for the groups `group` (a 0-based code per appearance,
/// `count` groups).
pub fn group_summary(
    entries: &[Appearance],
    group: &[usize],
    count: usize,
) -> Result<Vec<GroupSummary>> {
    if group.len() != entries.len() || group.iter().any(|&g| g >= count) {
        return Err(Error::new(
            "patworks:metrics:PairAlignment",
            "Expected one group code per appearance.",
        ));
    }
    let (totals, weight) = loss_totals(entries, group, count);
    let mut out = Vec::with_capacity(count);
    for g in 0..count {
        let members: Vec<&Appearance> = entries
            .iter()
            .zip(group)
            .filter(|(_, &c)| c == g)
            .map(|(e, _)| e)
            .collect();
        let mut samples: Vec<usize> = members.iter().map(|e| e.sample).collect();
        crate::sort::sort_usize(&mut samples);
        samples.dedup();
        let pairs = members.iter().filter(|e| e.included()).count();
        let missing = members.iter().filter(|e| e.missing()).count();
        let s = scores(&totals[g], weight[g]);
        let mut extra = [f64::NAN; 6];
        let kept: Vec<&&Appearance> = members.iter().filter(|e| e.included()).collect();
        if kept.len() >= 2 {
            let y: Vec<f64> = kept.iter().map(|e| e.observed).collect();
            let w: Vec<f64> = kept.iter().map(|e| e.weight).collect();
            let pa: Vec<f64> = kept.iter().map(|e| e.prediction_a).collect();
            let pb: Vec<f64> = kept.iter().map(|e| e.prediction_b).collect();
            let a = regression_scores(&y, &pa, Some(&w))?;
            let b = regression_scores(&y, &pb, Some(&w))?;
            extra = [a.sep, b.sep, a.syx, b.syx, a.slope, b.slope];
        }
        out.push(GroupSummary {
            appearances: members.len(),
            unique_samples: samples.len(),
            pairs,
            missing_pairs: missing,
            zero_weight_pairs: members.len() - missing - pairs,
            weight_sum: weight[g],
            rmse: [s[0], s[1]],
            mae: [s[2], s[3]],
            bias: [s[4], s[5]],
            sep: [extra[0], extra[1]],
            syx: [extra[2], extra[3]],
            slope: [extra[4], extra[5]],
        });
    }
    Ok(out)
}

/// `patworks.outliers.internal.linearPercentile` (NaN if any value is NaN).
pub fn linear_percentile(values: &[f64], probability: f64) -> f64 {
    if values.is_empty() || values.iter().any(|v| v.is_nan()) {
        return f64::NAN;
    }
    let mut sorted = values.to_vec();
    crate::sort::sort_f64(&mut sorted);
    let position = 1.0 + (sorted.len() as f64 - 1.0) * probability;
    let left = position.floor();
    let right = position.ceil();
    let fraction = position - left;
    let (l, r) = (sorted[left as usize - 1], sorted[right as usize - 1]);
    if fraction < 0.5 {
        l + (r - l) * fraction
    } else {
        r - (r - l) * (1.0 - fraction)
    }
}

/// One row of `Intervals` (one response).
#[derive(Clone, Debug, PartialEq)]
pub struct Interval {
    /// "DeltaRMSE", "DeltaMAE" or "DeltaBias".
    pub metric: &'static str,
    pub estimate: f64,
    pub lower: f64,
    pub upper: f64,
    /// Units with positive weight among the included appearances.
    pub clusters: usize,
    pub valid_replicates: usize,
}

/// Most bootstrap draws kept (each keeps three differences).
pub const MAX_PAIRED_BOOTSTRAPS: usize = crate::permutation::MAX_NULL_VALUES / 3;

/// `pairedIntervals`: `cluster` is the 0-based unit of each appearance in
/// sorted order of the unit labels (`unique(entries.(field))`), `count`
/// units; `estimates` are the summary's DeltaRMSE, DeltaMAE, DeltaBias.
pub fn paired_intervals(
    entries: &[Appearance],
    cluster: &[usize],
    count: usize,
    num_bootstraps: usize,
    confidence: f64,
    seed: u32,
    estimates: [f64; 3],
) -> Result<[Interval; 3]> {
    if num_bootstraps < 2 {
        return Err(Error::new(
            "patworks:metrics:PairBootstrap",
            "Specify at least two draws and an independent BootstrapUnit.",
        ));
    }
    if num_bootstraps > MAX_PAIRED_BOOTSTRAPS {
        return Err(Error::new(
            "patworks:metrics:PairBootstrap",
            format!("At most {MAX_PAIRED_BOOTSTRAPS} bootstrap draws are kept."),
        ));
    }
    if !(confidence > 0.0 && confidence < 1.0) {
        return Err(Error::new(
            "MATLAB:validators:mustBeLessThan",
            "Confidence must lie between 0 and 1 (exclusive).",
        ));
    }
    if cluster.len() != entries.len() || cluster.iter().any(|&c| c >= count) {
        return Err(Error::new(
            "patworks:metrics:PairBootstrap",
            "Expected one unit code per appearance.",
        ));
    }
    if count < 2 {
        return Err(Error::new(
            "patworks:metrics:PairBootstrap",
            "At least two tested independent units are required.",
        ));
    }
    let (totals, weight) = loss_totals(entries, cluster, count);
    let represented = weight.iter().filter(|&&w| w > 0.0).count();
    let mut stream = Mt19937::matlab(seed);
    let mut draws: [Vec<f64>; 3] = [
        Vec::with_capacity(num_bootstraps),
        Vec::with_capacity(num_bootstraps),
        Vec::with_capacity(num_bootstraps),
    ];
    for _ in 0..num_bootstraps {
        let mut aggregate = [0.0; 6];
        let mut w = 0.0;
        for _ in 0..count {
            let unit = stream.randi(count) - 1;
            for (a, t) in aggregate.iter_mut().zip(&totals[unit]) {
                *a += t;
            }
            w += weight[unit];
        }
        let v = scores(&aggregate, w);
        draws[0].push(v[1] - v[0]);
        draws[1].push(v[3] - v[2]);
        draws[2].push(v[5] - v[4]);
    }
    let tail = (1.0 - confidence) / 2.0;
    let names = ["DeltaRMSE", "DeltaMAE", "DeltaBias"];
    let make = |m: usize| {
        let mut row = Interval {
            metric: names[m],
            estimate: estimates[m],
            lower: f64::NAN,
            upper: f64::NAN,
            clusters: represented,
            valid_replicates: 0,
        };
        if represented < 2 {
            return row;
        }
        let finite: Vec<f64> = draws[m].iter().copied().filter(|v| v.is_finite()).collect();
        row.valid_replicates = finite.len();
        if finite.len() >= 2 {
            row.lower = linear_percentile(&finite, tail);
            row.upper = linear_percentile(&finite, 1.0 - tail);
        }
        row
    };
    Ok([make(0), make(1), make(2)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentile_matches_numpy_linear() {
        let v = [3.0, 1.0, 2.0, 4.0];
        assert_eq!(linear_percentile(&v, 0.5), 2.5);
        assert_eq!(linear_percentile(&v, 0.0), 1.0);
        assert_eq!(linear_percentile(&v, 1.0), 4.0);
    }

    #[test]
    fn two_unit_bootstrap_has_the_extreme_limits() {
        // pairedModelComparison bootstrapDrawsWholeUnitsAndIsPaired.
        let e = |s, p_a, p_b| Appearance {
            sample: s,
            observed: 0.0,
            prediction_a: p_a,
            prediction_b: p_b,
            weight: 1.0,
        };
        let entries = [e(0, 1.0, 0.0), e(1, 1.0, 0.0), e(2, 5.0, 1.0)];
        let summary = group_summary(&entries, &[0, 0, 0], 1).unwrap();
        let d = summary[0].rmse[1] - summary[0].rmse[0];
        assert!((d - ((1.0f64 / 3.0).sqrt() - 3.0)).abs() < 1e-12);
        let r = paired_intervals(&entries, &[0, 0, 1], 2, 200, 0.9, 51, [d, 0.0, 0.0]).unwrap();
        assert!((r[0].lower + 4.0).abs() < 1e-12 && (r[0].upper + 1.0).abs() < 1e-12);
        assert_eq!(r[0].clusters, 2);
        assert_eq!(r[0].valid_replicates, 200);
    }
}

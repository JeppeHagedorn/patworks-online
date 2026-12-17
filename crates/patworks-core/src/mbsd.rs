//! Moving-block standard deviation for blend-uniformity end points. Port of
//! `patworks.monitoring.movingBlockSD` (Sekulic et al. 1996, Anal. Chem. 68,
//! 509-513), in a batch form and an incremental form that agree.
//!
//! For every block of `block_size` consecutive scans, each variable's sample
//! standard deviation (divisor B - 1) across the block; one value per block
//! summarises them (mean, root mean variance or maximum). With a threshold,
//! the end point is the last scan of the first block that completes a run of
//! `consecutive` blocks strictly below it. Each block is declared at its last
//! scan, as a real-time rule would see it. Indices are 0-based.
//!
//! Beyond PATworks (the handoff's M5 requirement): `max_gap` with time stamps.
//! A block whose scans are separated by more than `max_gap` somewhere is not
//! valid: its value is NaN, it is never below the threshold, and it breaks a
//! run, so a run restarts after an acquisition gap. Time stamps must not
//! decrease.

use crate::error::{Error, Result};
use crate::matrix::Mat;
use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BlockStatistic {
    /// Mean of the per-variable SDs (default, Sekulic et al.).
    Mean,
    /// Square root of the mean variance.
    Pooled,
    /// The largest per-variable SD.
    Max,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MbsdOptions {
    pub block_size: usize,
    pub statistic: BlockStatistic,
    /// % RSD: each SD over the absolute block mean of its variable, times 100.
    pub relative: bool,
    pub threshold: Option<f64>,
    pub consecutive: usize,
    /// Largest allowed time step inside a block (needs time stamps).
    pub max_gap: Option<f64>,
}

impl Default for MbsdOptions {
    fn default() -> Self {
        MbsdOptions {
            block_size: 10,
            statistic: BlockStatistic::Mean,
            relative: false,
            threshold: None,
            consecutive: 1,
            max_gap: None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct MbsdResult {
    /// One value per block (NaN for a block spanning a gap).
    pub value: Vec<f64>,
    /// Blocks x variables: SD (or % RSD) per variable.
    pub variable_sd: Mat,
    /// Last scan of each block (its first is `last - block_size + 1`).
    pub last: Vec<usize>,
    /// Time stamp of each block's last scan (the scan index without times).
    pub time: Vec<f64>,
    /// Value below the threshold per block (empty without a threshold).
    pub below: Vec<bool>,
    /// Blocks that span a gap longer than `max_gap`.
    pub gap: Vec<bool>,
    /// Scan, block and time of the end point, if reached.
    pub end_point: Option<usize>,
    pub end_point_block: Option<usize>,
    pub end_point_time: Option<f64>,
}

fn check_options(options: &MbsdOptions) -> Result<()> {
    if options.block_size < 2 {
        return Err(Error::new(
            "patworks:monitoring:MovingBlockSize",
            "BlockSize must be at least 2.",
        ));
    }
    if options.consecutive < 1 {
        return Err(Error::new(
            "patworks:monitoring:MovingBlockConsecutive",
            "Consecutive must be at least 1.",
        ));
    }
    if let Some(t) = options.threshold {
        if !(t.is_finite() && t > 0.0) {
            return Err(Error::new(
                "patworks:monitoring:MovingBlockThreshold",
                "Threshold must be a positive finite number.",
            ));
        }
    }
    if let Some(g) = options.max_gap {
        if !(g.is_finite() && g > 0.0) {
            return Err(Error::new(
                "patworks:monitoring:MovingBlockGap",
                "MaxGap must be a positive finite number.",
            ));
        }
    }
    Ok(())
}

/// Per-variable SDs of the scans in `block` and the block's value.
fn block_values(
    block: &[&[f64]],
    statistic: BlockStatistic,
    relative: bool,
) -> Result<(Vec<f64>, f64)> {
    let b = block.len() as f64;
    let p = block[0].len();
    let mut sd = vec![0.0; p];
    for (j, s) in sd.iter_mut().enumerate() {
        let mean = block.iter().map(|row| row[j]).sum::<f64>() / b;
        let variance = block
            .iter()
            .map(|row| (row[j] - mean) * (row[j] - mean))
            .sum::<f64>()
            / (b - 1.0);
        *s = variance.sqrt();
        if relative {
            if mean == 0.0 {
                return Err(Error::new(
                    "patworks:monitoring:MovingBlockZeroMean",
                    "Relative=true needs block means different from zero in every variable.",
                ));
            }
            *s = 100.0 * *s / mean.abs();
        }
    }
    let value = match statistic {
        BlockStatistic::Mean => sd.iter().sum::<f64>() / p as f64,
        BlockStatistic::Pooled => (sd.iter().map(|s| s * s).sum::<f64>() / p as f64).sqrt(),
        BlockStatistic::Max => sd.iter().cloned().fold(f64::NEG_INFINITY, f64::max),
    };
    Ok((sd, value))
}

/// The whole run at once. `time` is one stamp per scan (seconds, or any unit
/// `max_gap` is in), or `None`.
pub fn moving_block_sd(x: &Mat, time: Option<&[f64]>, options: &MbsdOptions) -> Result<MbsdResult> {
    check_options(options)?;
    let (n, p) = (x.rows, x.cols);
    if n < options.block_size {
        return Err(Error::new(
            "patworks:monitoring:MovingBlockLength",
            format!(
                "X has {n} scans; at least BlockSize = {} are required.",
                options.block_size
            ),
        ));
    }
    if p == 0 || !x.is_finite() {
        return Err(Error::new(
            "MATLAB:validators:mustBeFinite",
            "Scans must be finite (no NaN or Inf).",
        ));
    }
    let mut stream = MbsdStream::new(options.clone())?;
    let mut out = MbsdResult {
        value: Vec::new(),
        variable_sd: Mat::zeros(n - options.block_size + 1, p),
        last: Vec::new(),
        time: Vec::new(),
        below: Vec::new(),
        gap: Vec::new(),
        end_point: None,
        end_point_block: None,
        end_point_time: None,
    };
    if let Some(t) = time {
        if t.len() != n || t.iter().any(|v| !v.is_finite()) {
            return Err(Error::new(
                "patworks:monitoring:MovingBlockTime",
                "Time must be a finite vector with one value per scan.",
            ));
        }
    }
    for i in 0..n {
        if let Some(block) = stream.push(x.row(i), time.map(|t| t[i]))? {
            let k = block.block;
            out.variable_sd
                .row_mut(k)
                .copy_from_slice(&block.variable_sd);
            out.value.push(block.value);
            out.last.push(block.last);
            out.time.push(block.time);
            out.gap.push(block.gap);
            if options.threshold.is_some() {
                out.below.push(block.below);
            }
        }
    }
    out.end_point = stream.end_point;
    out.end_point_block = stream.end_point_block;
    out.end_point_time = stream.end_point_time;
    Ok(out)
}

/// One block, as the stream reports it.
#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    /// Block number (0-based) and its last scan.
    pub block: usize,
    pub last: usize,
    pub time: f64,
    pub value: f64,
    pub variable_sd: Vec<f64>,
    pub below: bool,
    pub gap: bool,
    /// The end point was reached at this block.
    pub end_point: bool,
}

/// Incremental moving-block SD: push scans one at a time, as they arrive.
/// It keeps only the last `block_size` scans and gives the same blocks and
/// end point as `moving_block_sd` on the whole run.
#[derive(Clone, Debug)]
pub struct MbsdStream {
    options: MbsdOptions,
    buffer: VecDeque<(Vec<f64>, Option<f64>)>,
    scans: usize,
    blocks: usize,
    run: usize,
    pub end_point: Option<usize>,
    pub end_point_block: Option<usize>,
    pub end_point_time: Option<f64>,
}

impl MbsdStream {
    pub fn new(options: MbsdOptions) -> Result<Self> {
        check_options(&options)?;
        Ok(MbsdStream {
            options,
            buffer: VecDeque::new(),
            scans: 0,
            blocks: 0,
            run: 0,
            end_point: None,
            end_point_block: None,
            end_point_time: None,
        })
    }

    /// Scans pushed so far.
    pub fn scans(&self) -> usize {
        self.scans
    }

    /// Add one scan (and its time stamp); returns the block it completes.
    pub fn push(&mut self, scan: &[f64], time: Option<f64>) -> Result<Option<Block>> {
        if let Some((first, _)) = self.buffer.front() {
            if first.len() != scan.len() {
                return Err(Error::new(
                    "patworks:estimator:FeatureMismatch",
                    "Every scan must have the same number of variables.",
                ));
            }
        }
        if scan.iter().any(|v| !v.is_finite()) {
            return Err(Error::new(
                "MATLAB:validators:mustBeFinite",
                "Scans must be finite (no NaN or Inf).",
            ));
        }
        let previous_time = self.buffer.back().map(|(_, t)| *t);
        match (previous_time, time) {
            (Some(Some(before)), Some(now)) if now < before => {
                return Err(Error::new(
                    "patworks:monitoring:MovingBlockTime",
                    "Time stamps must not decrease.",
                ));
            }
            (Some(Some(_)), None) | (Some(None), Some(_)) => {
                return Err(Error::new(
                    "patworks:monitoring:MovingBlockTime",
                    "Give a time stamp with every scan or with none.",
                ));
            }
            _ => {}
        }
        if self.options.max_gap.is_some() && time.is_none() {
            return Err(Error::new(
                "patworks:monitoring:MovingBlockTime",
                "MaxGap needs a time stamp with every scan.",
            ));
        }
        let index = self.scans;
        self.scans += 1;
        self.buffer.push_back((scan.to_vec(), time));
        if self.buffer.len() > self.options.block_size {
            self.buffer.pop_front();
        }
        if self.buffer.len() < self.options.block_size {
            return Ok(None);
        }
        let rows: Vec<&[f64]> = self.buffer.iter().map(|(s, _)| s.as_slice()).collect();
        let (variable_sd, mut value) =
            block_values(&rows, self.options.statistic, self.options.relative)?;
        let gap = match self.options.max_gap {
            Some(limit) => self
                .buffer
                .iter()
                .zip(self.buffer.iter().skip(1))
                .any(|((_, a), (_, b))| b.unwrap() - a.unwrap() > limit),
            None => false,
        };
        if gap {
            value = f64::NAN;
        }
        let below = self.options.threshold.is_some_and(|t| value < t);
        self.run = if below { self.run + 1 } else { 0 };
        let block = self.blocks;
        self.blocks += 1;
        let stamp = time.unwrap_or(index as f64);
        let mut reached = false;
        if self.end_point.is_none() && below && self.run >= self.options.consecutive {
            self.end_point = Some(index);
            self.end_point_block = Some(block);
            self.end_point_time = Some(stamp);
            reached = true;
        }
        Ok(Some(Block {
            block,
            last: index,
            time: stamp,
            value,
            variable_sd,
            below,
            gap,
            end_point: reached,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(values: &[f64]) -> Mat {
        Mat::new(values.len(), 1, values.to_vec()).unwrap()
    }

    fn opts(block_size: usize) -> MbsdOptions {
        MbsdOptions {
            block_size,
            ..Default::default()
        }
    }

    fn close(a: &[f64], b: &[f64]) {
        assert_eq!(a.len(), b.len());
        for (x, y) in a.iter().zip(b) {
            assert!((x - y).abs() < 1e-12, "{a:?} vs {b:?}");
        }
    }

    #[test]
    fn block_values_match_direct_standard_deviations() {
        // MovingBlockSDTest.blockValuesMatchDirectStandardDeviations
        let x = Mat::new(
            6,
            2,
            vec![1.0, 4.0, 2.0, 1.0, 4.0, 3.0, 8.0, 9.0, 16.0, 2.0, 32.0, 5.0],
        )
        .unwrap();
        let r = moving_block_sd(&x, None, &opts(3)).unwrap();
        for block in 0..4 {
            for j in 0..2 {
                let v: Vec<f64> = (block..block + 3).map(|i| x.get(i, j)).collect();
                let m = v.iter().sum::<f64>() / 3.0;
                let sd = (v.iter().map(|a| (a - m) * (a - m)).sum::<f64>() / 2.0).sqrt();
                assert!((r.variable_sd.get(block, j) - sd).abs() < 1e-12);
            }
            assert!(
                (r.value[block]
                    - (r.variable_sd.get(block, 0) + r.variable_sd.get(block, 1)) / 2.0)
                    .abs()
                    < 1e-12
            );
        }
        assert_eq!(r.last, vec![2, 3, 4, 5]);
        close(&r.time, &[2.0, 3.0, 4.0, 5.0]);
        assert!(r.below.is_empty() && r.end_point.is_none());
    }

    #[test]
    fn statistics_of_a_ramp_have_closed_forms() {
        let x = Mat::new(
            6,
            2,
            (1..=6).flat_map(|i| [i as f64, 2.0 * i as f64]).collect(),
        )
        .unwrap();
        let mean = moving_block_sd(&x, None, &opts(3)).unwrap();
        let pooled = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                statistic: BlockStatistic::Pooled,
                ..opts(3)
            },
        )
        .unwrap();
        let max = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                statistic: BlockStatistic::Max,
                ..opts(3)
            },
        )
        .unwrap();
        close(&mean.value, &[1.5; 4]);
        close(&pooled.value, &[2.5f64.sqrt(); 4]);
        close(&max.value, &[2.0; 4]);
        let wide = moving_block_sd(
            &column(&(1..=9).map(f64::from).collect::<Vec<_>>()),
            None,
            &opts(5),
        )
        .unwrap();
        close(&wide.value, &[(5.0f64 * 6.0 / 12.0).sqrt(); 5]);
    }

    #[test]
    fn relative_is_percent_of_the_absolute_block_mean() {
        let x: Vec<f64> = (1..=6).map(|i| 4.0 * i as f64).collect();
        let r = moving_block_sd(
            &column(&x),
            None,
            &MbsdOptions {
                relative: true,
                ..opts(3)
            },
        )
        .unwrap();
        let negative: Vec<f64> = x.iter().map(|v| -v).collect();
        let n = moving_block_sd(
            &column(&negative),
            None,
            &MbsdOptions {
                relative: true,
                ..opts(3)
            },
        )
        .unwrap();
        close(&r.value, &[50.0, 100.0 / 3.0, 25.0, 20.0]);
        close(&n.value, &r.value);
        let zero = moving_block_sd(
            &column(&[-1.0, 0.0, 1.0, 2.0]),
            None,
            &MbsdOptions {
                relative: true,
                ..opts(3)
            },
        );
        assert_eq!(
            zero.unwrap_err().id,
            "patworks:monitoring:MovingBlockZeroMean"
        );
    }

    #[test]
    fn end_point_is_the_last_scan_of_the_first_qualifying_run() {
        let x = column(&[0.0, 4.0, 0.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        let stamps: Vec<f64> = (0..10).map(|m| 60.0 * m as f64).collect();
        let r = moving_block_sd(
            &x,
            Some(&stamps),
            &MbsdOptions {
                threshold: Some(1.0),
                consecutive: 3,
                ..opts(2)
            },
        )
        .unwrap();
        let mut want = vec![4.0 / 2f64.sqrt(); 4];
        want.extend([0.0; 5]);
        close(&r.value, &want);
        assert_eq!(r.below, [vec![false; 4], vec![true; 5]].concat());
        // MATLAB block 7 and scan 8 (1-based).
        assert_eq!(
            (r.end_point_block, r.end_point, r.end_point_time),
            (Some(6), Some(7), Some(stamps[7]))
        );
        let single = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                threshold: Some(1.0),
                ..opts(2)
            },
        )
        .unwrap();
        assert_eq!(
            (single.end_point_block, single.end_point),
            (Some(4), Some(5))
        );
    }

    #[test]
    fn an_isolated_low_block_does_not_end_the_blend() {
        let x = column(&[0.0, 0.0, 4.0, 0.0, 0.0, 0.0, 0.0]);
        let r = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                threshold: Some(1.0),
                consecutive: 2,
                ..opts(2)
            },
        )
        .unwrap();
        assert_eq!(r.below, vec![true, false, false, true, true, true]);
        assert_eq!((r.end_point_block, r.end_point), (Some(4), Some(5)));
        let never = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                threshold: Some(1.0),
                consecutive: 20,
                ..opts(2)
            },
        )
        .unwrap();
        assert!(never.end_point.is_none());
    }

    #[test]
    fn handoff_a1_4_end_point_and_gap_reset() {
        // Scans [0, 2, 2, 2, 2], block 2, threshold 0.1, three blocks: SDs
        // [sqrt 2, 0, 0, 0] and the end point at the fifth scan (index 4).
        let x = column(&[0.0, 2.0, 2.0, 2.0, 2.0]);
        let o = MbsdOptions {
            threshold: Some(0.1),
            consecutive: 3,
            ..opts(2)
        };
        let r = moving_block_sd(&x, None, &o).unwrap();
        close(&r.value, &[2f64.sqrt(), 0.0, 0.0, 0.0]);
        assert_eq!(r.end_point, Some(4));
        // Times [0, 1, 2, 20, 21] s with a reset for gaps over 5 s: no end point.
        let t = [0.0, 1.0, 2.0, 20.0, 21.0];
        let gapped = moving_block_sd(
            &x,
            Some(&t),
            &MbsdOptions {
                max_gap: Some(5.0),
                ..o.clone()
            },
        )
        .unwrap();
        assert_eq!(gapped.gap, vec![false, false, true, false]);
        assert!(gapped.value[2].is_nan());
        assert_eq!(gapped.end_point, None);
        // Strictly below: a threshold equal to a positive block SD does not count.
        let equal = moving_block_sd(
            &x,
            None,
            &MbsdOptions {
                threshold: Some(2f64.sqrt()),
                consecutive: 1,
                ..opts(2)
            },
        )
        .unwrap();
        assert_eq!(equal.below[0], false);
        assert_eq!(equal.end_point, Some(2));
    }

    #[test]
    fn the_stream_agrees_with_the_batch_across_chunks() {
        let x: Vec<f64> = (0..200)
            .flat_map(|i| {
                let t = i as f64;
                [
                    (-t / 30.0).exp() * (t * 0.7).sin() + 0.001 * (t * 3.1).cos(),
                    1.0 + (-t / 40.0).exp() * (t * 0.3).cos(),
                ]
            })
            .collect();
        let x = Mat::new(200, 2, x).unwrap();
        let times: Vec<f64> = (0..200)
            .map(|i| i as f64 + if i >= 120 { 30.0 } else { 0.0 })
            .collect();
        let o = MbsdOptions {
            threshold: Some(0.02),
            consecutive: 4,
            max_gap: Some(5.0),
            ..opts(8)
        };
        let batch = moving_block_sd(&x, Some(&times), &o).unwrap();
        let mut stream = MbsdStream::new(o).unwrap();
        let mut values = Vec::new();
        for i in 0..200 {
            if let Some(b) = stream.push(x.row(i), Some(times[i])).unwrap() {
                values.push(b.value);
            }
        }
        assert_eq!(values.len(), batch.value.len());
        for (a, b) in values.iter().zip(&batch.value) {
            assert!(a == b || (a.is_nan() && b.is_nan()));
        }
        assert_eq!(stream.end_point, batch.end_point);
        assert_eq!(batch.gap.iter().filter(|g| **g).count(), 7);
    }

    #[test]
    fn invalid_inputs_are_rejected() {
        let x = Mat::new(3, 2, vec![1.0, 4.0, 2.0, 1.0, 4.0, 3.0]).unwrap();
        assert_eq!(
            moving_block_sd(&x, None, &opts(4)).unwrap_err().id,
            "patworks:monitoring:MovingBlockLength"
        );
        assert_eq!(
            moving_block_sd(&x, Some(&[1.0, 2.0]), &opts(2))
                .unwrap_err()
                .id,
            "patworks:monitoring:MovingBlockTime"
        );
        assert_eq!(
            moving_block_sd(&x, Some(&[1.0, 3.0, 2.0]), &opts(2))
                .unwrap_err()
                .id,
            "patworks:monitoring:MovingBlockTime"
        );
        assert_eq!(
            moving_block_sd(&x, None, &opts(1)).unwrap_err().id,
            "patworks:monitoring:MovingBlockSize"
        );
        let nan = Mat::new(3, 2, vec![1.0, 2.0, f64::NAN, 3.0, 4.0, 5.0]).unwrap();
        assert_eq!(
            moving_block_sd(&nan, None, &opts(2)).unwrap_err().id,
            "MATLAB:validators:mustBeFinite"
        );
        assert_eq!(
            moving_block_sd(
                &x,
                None,
                &MbsdOptions {
                    max_gap: Some(1.0),
                    ..opts(2)
                }
            )
            .unwrap_err()
            .id,
            "patworks:monitoring:MovingBlockTime"
        );
    }
}

//! Bindings (extras module) for `patworks_core::{cosmic_rays,
//! detector_noise}` and the list of points the Hampel filter replaces.
//! `web/patworks.js` checks the options, groups the scans and builds the
//! tables; one group of scans crosses at a time.
//!
//! Options arrive as JSON with every member present; `null` stands for no
//! saturation level. Indices are 0-based.

use super::augment::{numbers, object, parse, texts};
use super::{js_error, whole, JsError};
use patworks_core::baselines::hampel_points;
use patworks_core::cosmic_rays::{repair_group, GroupRepair, Method, Options};
use patworks_core::detector_noise::{
    darks, transfer, TransferOptions, DARK_ASSUMPTIONS, TRANSFER_ASSUMPTIONS,
};
use patworks_core::json::Value;
use patworks_core::Error;
use wasm_bindgen::prelude::*;

fn invalid(what: &str) -> JsError {
    js_error(Error::new(
        "patworks:preprocessing:CosmicRayInput",
        format!("The option {what} did not arrive as expected."),
    ))
}

fn index(value: usize) -> Value {
    Value::Number(value as f64)
}

fn text(value: &str) -> Value {
    Value::String(value.to_string())
}

fn indices(values: impl Iterator<Item = usize>) -> Vec<u32> {
    values.map(|v| v as u32).collect()
}

fn options_of(json: &str) -> Result<Options, JsError> {
    let given = parse(json)?;
    let real = |name: &str| {
        given
            .get_ci(name)
            .and_then(Value::as_f64)
            .ok_or_else(|| invalid(name))
    };
    let count = |name: &str| whole(name, real(name)?, 0);
    let method = match given.get_ci("method").and_then(Value::as_str) {
        Some("pair") => Method::Pair,
        Some("replicates") => Method::Replicates,
        Some("ubs") => Method::Ubs,
        _ => return Err(invalid("method")),
    };
    Ok(Options {
        method,
        threshold: real("threshold")?,
        gain: real("gain")?,
        read_variance: real("readVariance")?,
        width: count("width")?,
        max_event_width: count("maxEventWidth")?,
        max_noise_ratio: real("maxNoiseRatio")?,
        max_flag_fraction: real("maxFlagFraction")?,
        offset: given
            .get_ci("offset")
            .and_then(Value::as_bool)
            .ok_or_else(|| invalid("offset"))?,
        saturation_level: real("saturationLevel").unwrap_or(f64::INFINITY),
    })
}

/// One group of repeat scans compared.
#[wasm_bindgen]
pub struct CosmicRayGroup(GroupRepair, Option<usize>);

#[wasm_bindgen]
impl CosmicRayGroup {
    /// `x` holds the `m` scans of the group one after the other, in the
    /// order that decides ties. `detail` is the scan to report on every
    /// channel, or -1.
    pub fn repair(
        x: &[f64],
        m: f64,
        p: f64,
        options: &str,
        detail: f64,
    ) -> Result<CosmicRayGroup, JsError> {
        let detail = if detail < 0.0 {
            None
        } else {
            Some(whole("detail", detail, 0)?)
        };
        repair_group(
            x,
            whole("m", m, 0)?,
            whole("p", p, 0)?,
            &options_of(options)?,
            detail,
        )
        .map(|repair| Self(repair, detail))
        .map_err(js_error)
    }

    /// `{ reason, scans: [{ scale, offset, offsetFitted, noiseRatio,
    /// mismatch, review }], events: [{ scan, first, last, peak, peakScore,
    /// repairFirst, repairLast, reason, donors }] }`, NaN as null. `review`
    /// counts channels. Of a scan that does not follow its group only the
    /// highest events are listed, unless it is `detail`.
    #[wasm_bindgen(getter)]
    pub fn facts(&self) -> String {
        let member = |name: &str, value: Value| (name.to_string(), value);
        let scans = self.0.scans.iter().enumerate().map(|(k, scan)| {
            Value::Object(vec![
                member("scale", Value::Number(scan.scale)),
                member("offset", Value::Number(scan.offset)),
                member("offsetFitted", Value::Bool(scan.offset_fitted)),
                member("noiseRatio", Value::Number(scan.noise_ratio)),
                member("mismatch", Value::Bool(scan.mismatch)),
                member("review", index(self.0.reviewed(k))),
            ])
        });
        let events = self.0.listed(self.1).into_iter().map(|event| {
            Value::Object(vec![
                member("scan", index(event.scan)),
                member("first", index(event.first)),
                member("last", index(event.last)),
                member("peak", index(event.peak)),
                member("peakScore", Value::Number(event.peak_score)),
                member("repairFirst", index(event.repair_first)),
                member("repairLast", index(event.repair_last)),
                member("reason", text(event.reason)),
                member(
                    "donors",
                    Value::Array(event.donors.iter().map(|&d| index(d)).collect()),
                ),
            ])
        });
        object(vec![
            ("reason", text(self.0.reason)),
            ("scans", Value::Array(scans.collect())),
            ("events", Value::Array(events.collect())),
        ])
    }

    /// The scan, channel, donor and number of donors of every repaired
    /// value: four lists, one after the other.
    #[wasm_bindgen(getter)]
    pub fn changes(&self) -> Vec<u32> {
        let changes = &self.0.changes;
        indices(
            changes
                .iter()
                .map(|c| c.scan)
                .chain(changes.iter().map(|c| c.column))
                .chain(changes.iter().map(|c| c.donor))
                .chain(changes.iter().map(|c| c.donor_count)),
        )
    }

    #[wasm_bindgen(getter)]
    pub fn replacements(&self) -> Vec<f64> {
        self.0.changes.iter().map(|c| c.replacement).collect()
    }

    /// Of the scan asked for with `detail`.
    #[wasm_bindgen(getter)]
    pub fn limit(&self) -> Vec<f64> {
        self.0
            .detail
            .as_ref()
            .map_or(Vec::new(), |d| d.limit.clone())
    }

    #[wasm_bindgen(getter)]
    pub fn score(&self) -> Vec<f64> {
        self.0
            .detail
            .as_ref()
            .map_or(Vec::new(), |d| d.score.clone())
    }
}

/// Detector gain and read variance.
#[wasm_bindgen]
pub struct DetectorNoise {
    facts: String,
    mean_dark: Vec<f64>,
    level: Vec<f64>,
    variance: Vec<f64>,
    fitted: Vec<f64>,
    reasons: Vec<&'static str>,
}

#[wasm_bindgen]
impl DetectorNoise {
    pub fn darks(
        x: &[f64],
        rows: f64,
        cols: f64,
        threshold: f64,
        saturation_level: f64,
    ) -> Result<DetectorNoise, JsError> {
        let (k, p) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
        let r = darks(x, k, p, threshold, saturation_level).map_err(js_error)?;
        let spread = vec![
            ("medianReadVariance", Value::Number(r.median_read_variance)),
            ("consistencyConstant", Value::Number(r.consistency_constant)),
            ("nominalSE", Value::Number(r.nominal_se)),
            ("dispersion", Value::Number(r.dispersion)),
            ("channelVarianceSD", Value::Number(r.channel_variance_sd)),
            ("minChannelVariance", Value::Number(r.min_channel_variance)),
            ("maxChannelVariance", Value::Number(r.max_channel_variance)),
        ];
        let flat: Vec<f64> = r
            .hits
            .iter()
            .flat_map(|h| [h.0 as f64, h.1 as f64])
            .collect();
        let facts = object(vec![
            ("readVariance", Value::Number(r.read_variance)),
            ("readVarianceSE", Value::Number(r.read_variance_se)),
            ("degreesOfFreedom", index(r.degrees_of_freedom)),
            ("used", index(r.used)),
            ("hits", numbers(&flat)),
            ("spread", members(spread)),
            ("assumptions", fixed(&DARK_ASSUMPTIONS)),
            ("warnings", texts(&r.warnings)),
        ]);
        Ok(Self {
            facts,
            fitted: vec![r.read_variance; p],
            level: r.mean_dark.clone(),
            mean_dark: r.mean_dark,
            variance: r.variance,
            reasons: r.reasons,
        })
    }

    /// `groups` gives each row its group from 0; `dark` is empty for none,
    /// `read_variance` NaN to fit it.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = photonTransfer)]
    pub fn photon_transfer(
        x: &[f64],
        rows: f64,
        cols: f64,
        groups: &[u32],
        dark: &[f64],
        read_variance: f64,
        threshold: f64,
        saturation_level: f64,
    ) -> Result<DetectorNoise, JsError> {
        let groups: Vec<usize> = groups.iter().map(|&g| g as usize).collect();
        let options = TransferOptions {
            groups: &groups,
            dark: (!dark.is_empty()).then_some(dark),
            read_variance: (!read_variance.is_nan()).then_some(read_variance),
            threshold,
            saturation_level,
        };
        let (n, p) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
        let r = transfer(x, n, p, &options).map_err(js_error)?;
        let fit = vec![
            ("dispersion", Value::Number(r.dispersion)),
            ("alpha", Value::Number(r.alpha)),
            ("excluded", index(r.excluded)),
            ("iterations", index(r.iterations)),
            ("converged", Value::Bool(r.converged)),
        ];
        let curvature = vec![
            ("coefficient", Value::Number(r.curvature.coefficient)),
            ("se", Value::Number(r.curvature.se)),
            ("zScore", Value::Number(r.curvature.z_score)),
            ("significant", Value::Bool(r.curvature.significant)),
            ("relativeEffect", Value::Number(r.curvature.relative_effect)),
        ];
        let check = vec![
            ("scales", numbers(&r.scale_check.scales)),
            ("statistic", Value::Number(r.scale_check.statistic)),
            ("degreesOfFreedom", index(r.scale_check.degrees_of_freedom)),
            ("pValue", Value::Number(r.scale_check.p_value)),
        ];
        let facts = object(vec![
            ("gain", Value::Number(r.gain)),
            ("gainSE", Value::Number(r.gain_se)),
            ("readVariance", Value::Number(r.read_variance)),
            ("readVarianceSE", Value::Number(r.read_variance_se)),
            ("degreesOfFreedom", index(r.degrees_of_freedom)),
            ("used", index(r.used)),
            ("fit", members(fit)),
            ("curvature", members(curvature)),
            ("scaleCheck", members(check)),
            ("assumptions", fixed(&TRANSFER_ASSUMPTIONS)),
            ("warnings", texts(&r.warnings)),
        ]);
        Ok(Self {
            facts,
            mean_dark: Vec::new(),
            level: r.level,
            variance: r.variance,
            fitted: r.fitted,
            reasons: r.reasons,
        })
    }

    #[wasm_bindgen(getter)]
    pub fn facts(&self) -> String {
        self.facts.clone()
    }

    #[wasm_bindgen(getter, js_name = meanDark)]
    pub fn mean_dark(&self) -> Vec<f64> {
        self.mean_dark.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn level(&self) -> Vec<f64> {
        self.level.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn variance(&self) -> Vec<f64> {
        self.variance.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn fitted(&self) -> Vec<f64> {
        self.fitted.clone()
    }

    /// Why each point was left out: `[[point, reason], ...]` of the others.
    #[wasm_bindgen(getter)]
    pub fn reasons(&self) -> String {
        Value::Array(
            self.reasons
                .iter()
                .enumerate()
                .filter(|(_, reason)| !reason.is_empty())
                .map(|(k, reason)| Value::Array(vec![index(k), text(reason)]))
                .collect(),
        )
        .to_json()
    }
}

fn members(list: Vec<(&str, Value)>) -> Value {
    Value::Object(list.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn fixed(list: &[&str]) -> Value {
    Value::Array(list.iter().map(|v| text(v)).collect())
}

/// The points the Hampel filter replaces, by the same function as the step.
#[wasm_bindgen]
pub struct HampelPoints {
    at: Vec<u32>,
    values: Vec<f64>,
}

#[wasm_bindgen]
impl HampelPoints {
    /// `x` row-major with `cols` columns; the window is odd and at least 3.
    pub fn find(
        x: &[f64],
        cols: f64,
        window: f64,
        threshold: f64,
        min_deviation: f64,
    ) -> Result<HampelPoints, JsError> {
        let (cols, window) = (whole("cols", cols, 1)?, whole("window", window, 3)?);
        let mut found = HampelPoints {
            at: Vec::new(),
            values: Vec::new(),
        };
        for (row, spectrum) in x.chunks_exact(cols).enumerate() {
            hampel_points(
                spectrum,
                window,
                threshold,
                min_deviation,
                |column, median, sigma| {
                    found.at.extend([row as u32, column as u32]);
                    found.values.extend([median, sigma]);
                },
            );
        }
        Ok(found)
    }

    /// Row and column of each point, in turn.
    #[wasm_bindgen(getter)]
    pub fn at(&self) -> Vec<u32> {
        self.at.clone()
    }

    /// Local median and robust standard deviation of each point, in turn.
    #[wasm_bindgen(getter)]
    pub fn values(&self) -> Vec<f64> {
        self.values.clone()
    }
}

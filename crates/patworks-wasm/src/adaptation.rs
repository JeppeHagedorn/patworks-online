//! Bindings for the adaptation, monitoring and detection ports of wave 7:
//! TOP, DOP and CCA transfer (`transfer_projection`), loading space
//! standardization (`lss`), spectral registration (`registration`), the
//! variogram, the kernel two-sample test, the net analyte signal and the
//! reference-run replay (`reference_run`).
//! Options arrive checked and resolved by `web/patworks.js` (its "adaptation,
//! registration, variogram, kernel test and NAS" section); counts cross as JS
//! numbers (see `whole`); NaN stands for PATworks' [] where an option may be
//! empty. Results with many parts cross as JSON (non-finite numbers as null).

use super::{js_error, number, whole, JsError};
use patworks_core as core;
use patworks_core::json::Value;
use patworks_core::lss::{Extrapolation, Lss, LssOptions};
use patworks_core::registration::{
    PiecewiseOptions, PiecewiseRegistration, Polarity, RegistrationOptions, SpectralRegistration,
};
use patworks_core::transfer_projection::{
    CanonicalCorrelationTransfer, OrthogonalProjection, TopBasis,
};
use patworks_core::{Error, Mat};
use wasm_bindgen::prelude::*;

/// A row-major matrix whose shape crosses as JS numbers.
fn shaped(x: &[f64], rows: f64, cols: f64) -> Result<Mat, JsError> {
    let (r, c) = (whole("rows", rows, 0)?, whole("cols", cols, 0)?);
    if rows * cols != x.len() as f64 || r.checked_mul(c) != Some(x.len()) {
        return Err(js_error(Error::new(
            "patworks:arguments:Size",
            format!(
                "Expected {} x {} values, received {}.",
                number(rows),
                number(cols),
                x.len()
            ),
        )));
    }
    Mat::new(r, c, x.to_vec()).map_err(js_error)
}

/// A count, or None for NaN (PATworks' []).
fn optional_count(name: &str, value: f64, minimum: usize) -> Result<Option<usize>, JsError> {
    if value.is_nan() {
        Ok(None)
    } else {
        whole(name, value, minimum).map(Some)
    }
}

fn numbers(values: &[f64]) -> Value {
    Value::Array(values.iter().map(|v| Value::Number(*v)).collect())
}

fn counts(values: &[usize]) -> Value {
    Value::Array(values.iter().map(|v| Value::Number(*v as f64)).collect())
}

fn flags(values: &[bool]) -> Value {
    Value::Array(values.iter().map(|v| Value::Bool(*v)).collect())
}

fn texts<S: AsRef<str>>(values: &[S]) -> Value {
    Value::Array(
        values
            .iter()
            .map(|v| Value::String(v.as_ref().to_string()))
            .collect(),
    )
}

/// A matrix as a list of rows.
fn rows_of(m: &Mat) -> Value {
    Value::Array((0..m.rows).map(|i| numbers(m.row(i))).collect())
}

fn object(members: Vec<(&str, Value)>) -> String {
    Value::Object(
        members
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
    .to_json()
}

// --------------------------------------------------- TOP, DOP and CCA

enum Projection {
    Orthogonal(OrthogonalProjection),
    Canonical(CanonicalCorrelationTransfer),
}

/// A fitted TOP, DOP or CCA transfer, with the interface of `TransferModel`
/// (transform, denseMap, bias, columns, warnings, unstableWindows) and its
/// fitted properties as JSON (`details`).
#[wasm_bindgen]
pub struct ProjectionTransfer(Projection);

#[wasm_bindgen]
impl ProjectionTransfer {
    /// `TransferOrthogonalProjection` on paired standards: `secondary` is
    /// PATworks' X, `primary` its Metadata.XSource; numComponents NaN is [].
    #[wasm_bindgen(js_name = fitTop)]
    pub fn fit_top(
        secondary: &[f64],
        primary: &[f64],
        rows: f64,
        cols: f64,
        basis: &str,
        num_components: f64,
    ) -> Result<ProjectionTransfer, JsError> {
        let basis = TopBasis::parse(basis).map_err(js_error)?;
        OrthogonalProjection::top(
            &shaped(secondary, rows, cols)?,
            &shaped(primary, rows, cols)?,
            basis,
            optional_count("NumComponents", num_components, 1)?,
        )
        .map(|p| ProjectionTransfer(Projection::Orthogonal(p)))
        .map_err(js_error)
    }

    /// `DynamicOrthogonalProjection`: new-condition spectra `x` (rows x cols)
    /// with responses `y`; calibration spectra `source` (sourceRows x cols)
    /// with responses `sourceY`; kernelScale NaN is Silverman's rule.
    #[wasm_bindgen(js_name = fitDop)]
    #[allow(clippy::too_many_arguments)]
    pub fn fit_dop(
        x: &[f64],
        rows: f64,
        cols: f64,
        y: &[f64],
        source: &[f64],
        source_rows: f64,
        source_y: &[f64],
        num_components: f64,
        kernel_scale: f64,
    ) -> Result<ProjectionTransfer, JsError> {
        OrthogonalProjection::dop(
            &shaped(x, rows, cols)?,
            y,
            &shaped(source, source_rows, cols)?,
            source_y,
            whole("NumComponents", num_components, 1)?,
            if kernel_scale.is_nan() {
                None
            } else {
                Some(kernel_scale)
            },
        )
        .map(|p| ProjectionTransfer(Projection::Orthogonal(p)))
        .map_err(js_error)
    }

    /// `CanonicalCorrelationTransfer`; numCanonical NaN is Inf (all pairs).
    #[wasm_bindgen(js_name = fitCca)]
    pub fn fit_cca(
        secondary: &[f64],
        primary: &[f64],
        rows: f64,
        cols: f64,
        num_components: f64,
        num_canonical: f64,
    ) -> Result<ProjectionTransfer, JsError> {
        CanonicalCorrelationTransfer::fit(
            &shaped(secondary, rows, cols)?,
            &shaped(primary, rows, cols)?,
            whole("NumComponents", num_components, 1)?,
            optional_count("NumCanonical", num_canonical, 1)?,
        )
        .map(|c| ProjectionTransfer(Projection::Canonical(c)))
        .map_err(js_error)
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        match &self.0 {
            Projection::Orthogonal(p) => p.columns(),
            Projection::Canonical(c) => c.columns(),
        }
    }

    /// Transform rows (rows x columns).
    pub fn transform(&self, x: &[f64], rows: f64) -> Result<Vec<f64>, JsError> {
        let x = shaped(x, rows, self.columns() as f64)?;
        let out = match &self.0 {
            Projection::Orthogonal(p) => p.transform(&x),
            Projection::Canonical(c) => c.transform(&x),
        };
        Ok(out.map_err(js_error)?.data)
    }

    /// The map as a dense p x p matrix T (row-major): transform(X) = X T + bias.
    #[wasm_bindgen(js_name = denseMap)]
    pub fn dense_map(&self) -> Result<Vec<f64>, JsError> {
        let p = self.columns();
        if (p as f64) * (p as f64) > core::transfer::MAX_MAP_VALUES as f64 {
            return Err(js_error(Error::new(
                "patworks:adaptation:TooLarge",
                format!(
                    "The dense map would hold {} values; at most {} are allowed.",
                    p * p,
                    core::transfer::MAX_MAP_VALUES
                ),
            )));
        }
        let mut identity = Mat::zeros(p, p);
        for j in 0..p {
            identity.data[j * p + j] = 1.0;
        }
        let t = match &self.0 {
            Projection::Orthogonal(o) => o.transform(&identity),
            Projection::Canonical(c) => {
                // X T + bias with bias = SourceMean - TargetMean T.
                let mut centred = identity.clone();
                for j in 0..p {
                    for (v, m) in centred.row_mut(j).iter_mut().zip(&c.target_mean) {
                        *v += m;
                    }
                }
                c.transform(&centred).map(|mut m| {
                    for j in 0..p {
                        for (v, s) in m.row_mut(j).iter_mut().zip(&c.source_mean) {
                            *v -= s;
                        }
                    }
                    m
                })
            }
        };
        Ok(t.map_err(js_error)?.data)
    }

    #[wasm_bindgen(getter)]
    pub fn bias(&self) -> Vec<f64> {
        match &self.0 {
            Projection::Orthogonal(p) => vec![0.0; p.columns()],
            Projection::Canonical(c) => {
                let zero = Mat::zeros(1, c.columns());
                c.transform(&zero).map(|m| m.data).unwrap_or_default()
            }
        }
    }

    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> Vec<String> {
        match &self.0 {
            Projection::Orthogonal(_) => Vec::new(),
            Projection::Canonical(c) => c.warnings.clone(),
        }
    }

    #[wasm_bindgen(getter, js_name = unstableWindows)]
    pub fn unstable_windows(&self) -> usize {
        0
    }

    /// The fitted properties: TOP/DOP xLoadings (p x K rows), singularValues,
    /// and for DOP virtualStandards and effectiveKernelScale; CCA
    /// canonicalCorrelations, weights (p x C), loadings (C x p), sourceMean,
    /// targetMean.
    #[wasm_bindgen(getter)]
    pub fn details(&self) -> String {
        match &self.0 {
            Projection::Orthogonal(p) => {
                let mut members = vec![
                    ("xLoadings", rows_of(&p.loadings)),
                    ("singularValues", numbers(&p.singular_values)),
                ];
                if !p.kernel_scale.is_nan() {
                    members.push(("virtualStandards", rows_of(&p.virtual_standards)));
                    members.push(("effectiveKernelScale", Value::Number(p.kernel_scale)));
                }
                object(members)
            }
            Projection::Canonical(c) => object(vec![
                ("canonicalCorrelations", numbers(&c.correlations)),
                ("weights", rows_of(&c.weights)),
                ("loadings", rows_of(&c.loadings)),
                ("sourceMean", numbers(&c.source_mean)),
                ("targetMean", numbers(&c.target_mean)),
            ]),
        }
    }
}

// ------------------------------------------- loading space standardization

/// A fitted `LoadingSpaceStandardization`.
#[wasm_bindgen]
pub struct LssModel(Lss);

/// Standardised spectra and the warning raised (Extrapolation "warn").
#[wasm_bindgen]
pub struct LssOutput {
    x: Vec<f64>,
    warnings: Vec<String>,
}

#[wasm_bindgen]
impl LssOutput {
    #[wasm_bindgen(getter, js_name = X)]
    pub fn x(&self) -> Vec<f64> {
        self.x.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> Vec<String> {
        self.warnings.clone()
    }
}

#[wasm_bindgen]
impl LssModel {
    /// Fit on the designed set (rows x cols), each row's 0-based sample
    /// index and temperature; reference NaN is the median designed level.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        design: &[f64],
        rows: f64,
        cols: f64,
        samples: &[u32],
        temperature: &[f64],
        num_components: f64,
        polynomial_order: f64,
        reference: f64,
        extrapolation: &str,
        level_tolerance: f64,
    ) -> Result<LssModel, JsError> {
        let options = LssOptions {
            num_components: whole("NumComponents", num_components, 1)?,
            polynomial_order: whole("PolynomialOrder", polynomial_order, 1)?,
            reference_temperature: if reference.is_nan() {
                None
            } else {
                Some(reference)
            },
            extrapolation: Extrapolation::parse(extrapolation).map_err(js_error)?,
            level_tolerance,
        };
        let samples: Vec<usize> = samples.iter().map(|&s| s as usize).collect();
        Lss::fit(&shaped(design, rows, cols)?, &samples, temperature, options)
            .map(LssModel)
            .map_err(js_error)
    }

    /// Standardise rows measured at `temperature` (one per row, or one).
    pub fn transform(
        &self,
        x: &[f64],
        rows: f64,
        temperature: &[f64],
    ) -> Result<LssOutput, JsError> {
        let x = shaped(x, rows, self.0.columns as f64)?;
        let (out, warnings) = self.0.transform(&x, temperature).map_err(js_error)?;
        Ok(LssOutput {
            x: out.data,
            warnings,
        })
    }

    #[wasm_bindgen(getter)]
    pub fn columns(&self) -> usize {
        self.0.columns
    }

    /// The p x A loadings at a temperature (row-major).
    pub fn loadings(&self, temperature: f64) -> Vec<f64> {
        self.0.loadings(temperature).data
    }

    /// The fitted properties as JSON (coefficients as d -> p x A rows).
    #[wasm_bindgen(getter)]
    pub fn details(&self) -> String {
        let m = &self.0;
        object(vec![
            ("temperatureLevels", numbers(&m.levels)),
            ("temperatureRange", numbers(&m.range)),
            (
                "effectiveReferenceTemperature",
                Value::Number(m.reference_temperature),
            ),
            ("temperatureCenter", Value::Number(m.center)),
            ("temperatureScale", Value::Number(m.half_width)),
            (
                "coefficients",
                Value::Array(m.coefficients.iter().map(rows_of).collect()),
            ),
            ("referenceLoadings", rows_of(&m.reference_loadings)),
            ("singularValues", numbers(&m.singular_values)),
            (
                "numDesignSamples",
                Value::Number(m.num_design_samples as f64),
            ),
        ])
    }
}

// --------------------------------------------------------- registration

/// Aligned spectra (row-major) and per-row diagnostics as JSON.
#[wasm_bindgen]
pub struct RegistrationOutput {
    x: Vec<f64>,
    json: String,
}

#[wasm_bindgen]
impl RegistrationOutput {
    #[wasm_bindgen(getter, js_name = X)]
    pub fn x(&self) -> Vec<f64> {
        self.x.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.json.clone()
    }
}

/// A fitted `SpectralRegistration`.
#[wasm_bindgen]
pub struct RegistrationModel(SpectralRegistration);

#[wasm_bindgen]
impl RegistrationModel {
    /// Fit on spectra (rows x cols) on `axis`; an empty `reference` is the
    /// mean calibration spectrum.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        max_shift: f64,
        reference: &[f64],
        search_points: f64,
        shift_tolerance: f64,
    ) -> Result<RegistrationModel, JsError> {
        let options = RegistrationOptions {
            max_shift,
            reference: if reference.is_empty() {
                None
            } else {
                Some(reference.to_vec())
            },
            search_points: whole("SearchPoints", search_points, 3)?,
            shift_tolerance,
        };
        SpectralRegistration::fit(&shaped(x, rows, cols)?, axis, options)
            .map(RegistrationModel)
            .map_err(js_error)
    }

    pub fn register(&self, x: &[f64], rows: f64) -> Result<RegistrationOutput, JsError> {
        let x = shaped(x, rows, self.0.input_axis.len() as f64)?;
        let r = self.0.register(&x).map_err(js_error)?;
        Ok(RegistrationOutput {
            x: r.output.data,
            json: object(vec![
                ("shifts", numbers(&r.shifts)),
                ("objective", numbers(&r.objective)),
                ("atBoundary", flags(&r.at_boundary)),
            ]),
        })
    }

    #[wasm_bindgen(getter, js_name = outputAxis)]
    pub fn output_axis(&self) -> Vec<f64> {
        self.0.output_axis.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn support(&self) -> Vec<u8> {
        self.0.support.iter().map(|&s| s as u8).collect()
    }

    #[wasm_bindgen(getter, js_name = referenceSpectrum)]
    pub fn reference_spectrum(&self) -> Vec<f64> {
        self.0.reference_spectrum.clone()
    }
}

/// A fitted `PiecewiseSpectralRegistration`.
#[wasm_bindgen]
pub struct PiecewiseRegistrationModel {
    model: PiecewiseRegistration,
    names: Vec<String>,
}

fn polarities(json: &str) -> Result<Vec<Polarity>, JsError> {
    let value = Value::parse(json).map_err(js_error)?;
    let list = value.as_array().unwrap_or(&[]);
    list.iter()
        .map(|v| match v.as_str() {
            Some("max") => Ok(Polarity::Max),
            Some("min") => Ok(Polarity::Min),
            _ => Err(js_error(Error::new(
                "MATLAB:validators:mustBeMember",
                "Polarity must be \"max\" or \"min\".",
            ))),
        })
        .collect()
}

fn names_of(json: &str) -> Result<Vec<String>, JsError> {
    let value = Value::parse(json).map_err(js_error)?;
    Ok(value
        .as_array()
        .unwrap_or(&[])
        .iter()
        .map(|v| v.as_str().unwrap_or("").to_string())
        .collect())
}

#[wasm_bindgen]
impl PiecewiseRegistrationModel {
    /// Fit on spectra on `axis`; `windows` flat [low, high] pairs;
    /// `polarity` and `names` JSON lists (one per window); `minProminence`
    /// one per window; an empty `reference` is the mean spectrum.
    #[allow(clippy::too_many_arguments)]
    pub fn fit(
        x: &[f64],
        rows: f64,
        cols: f64,
        axis: &[f64],
        windows: &[f64],
        max_shift: f64,
        polarity: &str,
        min_prominence: &[f64],
        reference: &[f64],
        names: &str,
    ) -> Result<PiecewiseRegistrationModel, JsError> {
        let options = PiecewiseOptions {
            windows: windows
                .chunks(2)
                .filter(|c| c.len() == 2)
                .map(|c| [c[0], c[1]])
                .collect(),
            max_shift,
            polarity: polarities(polarity)?,
            min_prominence: min_prominence.to_vec(),
            reference: if reference.is_empty() {
                None
            } else {
                Some(reference.to_vec())
            },
        };
        let names = names_of(names)?;
        let model = PiecewiseRegistration::fit(&shaped(x, rows, cols)?, axis, options, &names)
            .map_err(js_error)?;
        Ok(PiecewiseRegistrationModel { model, names })
    }

    /// Register rows; `strict` raises UnresolvedAnchor (transform), else
    /// unresolved rows are NaN (register).
    pub fn register(
        &self,
        x: &[f64],
        rows: f64,
        strict: bool,
    ) -> Result<RegistrationOutput, JsError> {
        let x = shaped(x, rows, self.model.input_axis.len() as f64)?;
        let r = self
            .model
            .register(&x, strict, &self.names)
            .map_err(js_error)?;
        let status: Vec<&str> = r.status.iter().map(|s| s.name()).collect();
        Ok(RegistrationOutput {
            x: r.output.data,
            json: object(vec![
                ("positions", rows_of(&r.positions)),
                ("status", texts(&status)),
                (
                    "candidates",
                    Value::Array(r.candidates.iter().map(|c| numbers(c)).collect()),
                ),
            ]),
        })
    }

    #[wasm_bindgen(getter, js_name = outputAxis)]
    pub fn output_axis(&self) -> Vec<f64> {
        self.model.output_axis.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn support(&self) -> Vec<u8> {
        self.model.support.iter().map(|&s| s as u8).collect()
    }

    #[wasm_bindgen(getter, js_name = referenceSpectrum)]
    pub fn reference_spectrum(&self) -> Vec<f64> {
        self.model.reference_spectrum.clone()
    }

    #[wasm_bindgen(getter, js_name = referencePositions)]
    pub fn reference_positions(&self) -> Vec<f64> {
        self.model.reference_positions.clone()
    }
}

// ---------------------------------------------------------------- variogram

/// `patworks.monitoring.variogram` of the columns of `a` (rows x cols);
/// maxLag NaN is floor(N/2); an empty `mass` is equal masses. JSON result.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn variogram(
    a: &[f64],
    rows: f64,
    cols: f64,
    max_lag: f64,
    relative: bool,
    mass: &[f64],
    nugget_lags: f64,
    spacing: f64,
    num_increments: f64,
) -> Result<String, JsError> {
    let options = core::variogram::VariogramOptions {
        max_lag: optional_count("MaxLag", max_lag, 1)?,
        relative,
        mass: if mass.is_empty() {
            None
        } else {
            Some(mass.to_vec())
        },
        nugget_lags: whole("NuggetLags", nugget_lags, 2)?,
        spacing,
        num_increments: whole("NumIncrements", num_increments, 1)?,
    };
    let r = core::variogram::variogram(&shaped(a, rows, cols)?, &options).map_err(js_error)?;
    Ok(object(vec![
        ("lag", counts(&r.lag)),
        ("V", rows_of(&r.v)),
        ("numPairs", counts(&r.num_pairs)),
        ("nugget", numbers(&r.nugget)),
        ("nuggetTruncated", flags(&r.nugget_truncated)),
        ("sill", numbers(&r.sill)),
        ("range", numbers(&r.range)),
        ("systematic", rows_of(&r.systematic)),
        ("stratified", rows_of(&r.stratified)),
        ("random", numbers(&r.random)),
        ("lotMean", numbers(&r.lot_mean)),
        ("heterogeneity", rows_of(&r.heterogeneity)),
        ("nuggetLags", Value::Number(r.nugget_lags as f64)),
    ]))
}

// ------------------------------------------------------- kernel two-sample

/// `patworks.monitoring.kernelTwoSampleTest`; groups are 0-based specimen
/// codes (empty with `grouped` false); kernelScale NaN is the pooled median.
#[wasm_bindgen(js_name = kernelTwoSampleTest)]
#[allow(clippy::too_many_arguments)]
pub fn kernel_two_sample_test(
    reference: &[f64],
    reference_rows: f64,
    incoming: &[f64],
    incoming_rows: f64,
    cols: f64,
    grouped: bool,
    reference_groups: &[u32],
    new_groups: &[u32],
    num_permutations: f64,
    kernel_scale: f64,
    seed: f64,
    max_kernel_bytes: f64,
) -> Result<String, JsError> {
    let seed = whole("Seed", seed, 0)?;
    if seed > u32::MAX as usize {
        return Err(js_error(Error::new(
            "MATLAB:validators:mustBeLessThanOrEqual",
            "Seed must be at most 4294967295.",
        )));
    }
    let options = core::kernel_two_sample::KernelTestOptions {
        num_permutations: whole("NumPermutations", num_permutations, 0)?,
        kernel_scale: if kernel_scale.is_nan() {
            None
        } else {
            Some(kernel_scale)
        },
        seed: seed as u32,
        max_kernel_bytes,
    };
    let rg: Vec<usize> = reference_groups.iter().map(|&g| g as usize).collect();
    let ng: Vec<usize> = new_groups.iter().map(|&g| g as usize).collect();
    let r = core::kernel_two_sample::kernel_two_sample_test(
        &shaped(reference, reference_rows, cols)?,
        &shaped(incoming, incoming_rows, cols)?,
        grouped.then_some(rg.as_slice()),
        grouped.then_some(ng.as_slice()),
        &options,
    )
    .map_err(js_error)?;
    Ok(object(vec![
        ("mmd2", Value::Number(r.mmd2)),
        ("pValue", Value::Number(r.p_value)),
        ("extremeCount", Value::Number(r.extreme_count as f64)),
        ("bandwidth", Value::Number(r.bandwidth)),
        (
            "bandwidthMethod",
            Value::String(r.bandwidth_method.to_string()),
        ),
        ("nullStatistics", numbers(&r.null_statistics)),
        ("referenceUnits", Value::Number(r.reference_units as f64)),
        ("newUnits", Value::Number(r.new_units as f64)),
        ("referenceScanCounts", counts(&r.reference_scan_counts)),
        ("newScanCounts", counts(&r.new_scan_counts)),
        ("estimatedPairwiseBytes", Value::Number(r.estimated_bytes)),
    ]))
}

// ---------------------------------------------------- net analyte signal

/// `patworks.detection.fitNetAnalyteSignal`; `blankRows` 0 for no
/// evaluation blanks; components NaN is the background's numerical rank.
/// JSON model (basis as p x K rows).
#[wasm_bindgen(js_name = fitNetAnalyteSignal)]
#[allow(clippy::too_many_arguments)]
pub fn fit_net_analyte_signal(
    reference: &[f64],
    reference_rows: f64,
    background: &[f64],
    background_rows: f64,
    cols: f64,
    blanks: &[f64],
    blank_rows: f64,
    components: f64,
) -> Result<String, JsError> {
    let blanks = shaped(blanks, blank_rows, cols)?;
    let m = core::net_analyte::NetAnalyteSignal::fit(
        &shaped(reference, reference_rows, cols)?,
        &shaped(background, background_rows, cols)?,
        (blanks.rows > 0).then_some(&blanks),
        optional_count("NumBackgroundComponents", components, 0)?,
    )
    .map_err(js_error)?;
    Ok(object(vec![
        ("backgroundBasis", rows_of(&m.background_basis)),
        ("backgroundRank", Value::Number(m.background_rank as f64)),
        (
            "backgroundNumericalRank",
            Value::Number(m.background_numerical_rank as f64),
        ),
        ("referenceSpectrum", numbers(&m.reference_spectrum)),
        ("netReferenceSpectrum", numbers(&m.net_reference_spectrum)),
        ("coefficients", numbers(&m.coefficients)),
        (
            "referenceNetFraction",
            Value::Number(m.reference_net_fraction),
        ),
        ("evaluationBlankScores", numbers(&m.evaluation_blank_scores)),
        ("blankRMS", Value::Number(m.blank_rms)),
        ("signalToErrorStatus", Value::String(m.status.to_string())),
    ]))
}

/// `applyNetAnalyteSignal` with a model's coefficients, background basis
/// (cols x k, row-major), blank RMS and status; JSON { signal,
/// signalToError, netSpectra? (rows) }.
#[wasm_bindgen(js_name = applyNetAnalyteSignal)]
#[allow(clippy::too_many_arguments)]
pub fn apply_net_analyte_signal(
    x: &[f64],
    rows: f64,
    cols: f64,
    coefficients: &[f64],
    basis: &[f64],
    k: f64,
    blank_rms: f64,
    available: bool,
    net_spectra: bool,
) -> Result<String, JsError> {
    let p = coefficients.len() as f64;
    let model = core::net_analyte::NetAnalyteSignal {
        background_basis: shaped(basis, p, k)?,
        background_rank: whole("k", k, 0)?,
        background_numerical_rank: 0,
        reference_spectrum: Vec::new(),
        net_reference_spectrum: Vec::new(),
        coefficients: coefficients.to_vec(),
        reference_net_fraction: f64::NAN,
        evaluation_blank_scores: Vec::new(),
        blank_rms,
        status: if available {
            "available"
        } else {
            "unavailable"
        },
    };
    let (signal, ratio, net) = model
        .apply(&shaped(x, rows, cols)?, net_spectra)
        .map_err(js_error)?;
    let mut members = vec![
        ("signal", numbers(&signal)),
        ("signalToError", numbers(&ratio)),
    ];
    if let Some(net) = net {
        members.push(("netSpectra", rows_of(&net)));
    }
    Ok(object(members))
}

// ------------------------------------------------------- replayReferenceRun

use patworks_core::reference_run::{
    self as run, Anchor, Assay, AssayMatch, Initial, ScanStatus, ScoreOptions, SpectralMethod,
};

const SCAN_STATUSES: [ScanStatus; 4] = [
    ScanStatus::Scored,
    ScanStatus::InvalidIntensity,
    ScanStatus::AwaitingReference,
    ScanStatus::UnresolvedComponentScore,
];

fn scan_status_code(s: ScanStatus) -> f64 {
    SCAN_STATUSES.iter().position(|&t| t == s).unwrap_or(0) as f64
}

fn indices(name: &str, values: &[f64]) -> Result<Vec<usize>, JsError> {
    values.iter().map(|&v| whole(name, v, 0)).collect()
}

/// `referenceScores`: intensities `x` (rows x cols), the library (k x
/// width), the reference row; `variables` the library's input columns
/// (0-based; empty = all), axes empty for none. Returns JSON { variables,
/// basis, status (codes: 0 scored, 1 invalid intensity, 2 awaiting
/// reference, 3 unresolved component score), statusLabel, invalidChannels,
/// scores (rows) }.
#[wasm_bindgen(js_name = referenceRunScores)]
#[allow(clippy::too_many_arguments)]
pub fn reference_run_scores(
    x: &[f64],
    rows: f64,
    cols: f64,
    library: &[f64],
    k: f64,
    width: f64,
    reference: f64,
    variables: &[f64],
    scan_axis: &[f64],
    library_axis: &[f64],
    centered_gradient: bool,
    window: f64,
) -> Result<String, JsError> {
    let x = shaped(x, rows, cols)?;
    let library = shaped(library, k, width)?;
    let options = ScoreOptions {
        library_variables: if variables.is_empty() {
            None
        } else {
            Some(indices("LibraryVariables", variables)?)
        },
        scan_axis: (!scan_axis.is_empty()).then(|| scan_axis.to_vec()),
        library_axis: (!library_axis.is_empty()).then(|| library_axis.to_vec()),
        method: if centered_gradient {
            SpectralMethod::CenteredGradient
        } else {
            SpectralMethod::Direct
        },
        window: whole("SpectralWindow", window, 1)?,
    };
    let r = run::reference_scores(&x, whole("reference", reference, 0)?, &library, &options)
        .map_err(js_error)?;
    let codes: Vec<f64> = r.status.iter().map(|&s| scan_status_code(s)).collect();
    let labels: Vec<&str> = r.status.iter().map(|s| s.label()).collect();
    Ok(object(vec![
        ("variables", counts(&r.variables)),
        ("basis", Value::String(r.basis.to_string())),
        ("status", numbers(&codes)),
        ("statusLabel", texts(&labels)),
        (
            "invalidChannels",
            Value::Array(r.invalid_channels.iter().map(|c| counts(c)).collect()),
        ),
        ("scores", rows_of(&r.scores)),
    ]))
}

fn optional_row(m: Option<usize>) -> Value {
    m.map_or(Value::Null, |r| Value::Number(r as f64))
}

fn match_json(m: &AssayMatch) -> Value {
    Value::Object(vec![
        ("explicit".to_string(), Value::Bool(m.explicit)),
        ("matchedRow".to_string(), optional_row(m.matched_row)),
        (
            "firstEligibleRow".to_string(),
            optional_row(m.first_eligible),
        ),
        (
            "status".to_string(),
            Value::String(m.status.label().to_string()),
        ),
    ])
}

/// `matchAssays` and `replayAnalyte` for every analyte. Scans: `status`
/// codes (as referenceRunScores returns them), `scores` (n x k, NaN where
/// unscored), `clock` (strictly increasing). Analytes: 0-based component,
/// slope, intercept. Assays: analyte index, sample and available times on
/// the clock (NaN: unknown availability), value (NaN: missing), evaluation
/// (1) or calibration (0), anchor (-1: none, -2: an unknown scan, else its
/// row), and the rank of the AssayID. Returns JSON { weights, assays
/// (matches), analytes: [{ calibrations, updates, version, raw, prediction,
/// windowStart, status }] }.
#[wasm_bindgen(js_name = referenceRunReplay)]
#[allow(clippy::too_many_arguments)]
pub fn reference_run_replay(
    status: &[f64],
    scores: &[f64],
    k: f64,
    clock: &[f64],
    component: &[f64],
    slope: &[f64],
    intercept: &[f64],
    analyte: &[f64],
    sample: &[f64],
    available: &[f64],
    value: &[f64],
    evaluation: &[u8],
    anchor: &[f64],
    id_rank: &[f64],
    min_assays: f64,
    prediction_window: f64,
) -> Result<String, JsError> {
    let n = clock.len();
    let scores = shaped(scores, n as f64, k)?;
    let size = |len: usize, want: usize, what: &str| -> Result<(), JsError> {
        if len == want {
            Ok(())
        } else {
            Err(js_error(Error::new(
                "patworks:arguments:Size",
                format!("Expected {want} {what}, received {len}."),
            )))
        }
    };
    size(status.len(), n, "scan statuses")?;
    let q = component.len();
    size(slope.len(), q, "slopes")?;
    size(intercept.len(), q, "intercepts")?;
    let m = analyte.len();
    for len in [
        sample.len(),
        available.len(),
        value.len(),
        evaluation.len(),
        anchor.len(),
        id_rank.len(),
    ] {
        size(len, m, "assay values")?;
    }
    if n == 0 {
        return Err(js_error(Error::new(
            "patworks:monitoring:RunClock",
            "Supply a nonempty column of scan times.",
        )));
    }
    let status: Vec<ScanStatus> = status
        .iter()
        .map(|&c| {
            SCAN_STATUSES
                .get(c as usize)
                .copied()
                .unwrap_or(ScanStatus::Scored)
        })
        .collect();
    let initial: Vec<Initial> = (0..q)
        .map(|j| {
            Ok(Initial {
                component: whole("Component", component[j], 0)?,
                slope: slope[j],
                intercept: intercept[j],
            })
        })
        .collect::<Result<_, JsError>>()?;
    if initial.iter().any(|i| i.component >= scores.cols) {
        return Err(js_error(Error::new(
            "MATLAB:notLessEqual",
            "Component must name a library row.",
        )));
    }
    let assays: Vec<Assay> = (0..m)
        .map(|i| {
            Ok(Assay {
                analyte: whole("analyte", analyte[i], 0)?,
                sample: sample[i],
                available: available[i],
                value: value[i],
                evaluation: evaluation[i] != 0,
                anchor: if anchor[i] == -1.0 {
                    Anchor::None
                } else if anchor[i] == -2.0 {
                    Anchor::Unknown
                } else {
                    let r = whole("anchor", anchor[i], 0)?;
                    if r >= n {
                        Anchor::Unknown
                    } else {
                        Anchor::Row(r)
                    }
                },
                id_rank: id_rank[i],
            })
        })
        .collect::<Result<_, JsError>>()?;
    let matches = run::match_assays(clock, &status, &assays).map_err(js_error)?;
    let weights = run::endpoint_weights(whole("PredictionWindow", prediction_window, 1)?);
    let min_assays = whole("MinAssays", min_assays, 2)?;
    let analytes: Vec<Value> = initial
        .iter()
        .enumerate()
        .map(|(j, init)| {
            let r = run::replay_analyte(
                &status,
                &scores.column(init.component),
                j,
                *init,
                &assays,
                &matches,
                min_assays,
                &weights,
            );
            let calibrations = r
                .calibrations
                .iter()
                .map(|c| {
                    Value::Object(vec![
                        ("firstRow".to_string(), Value::Number(c.first_row as f64)),
                        ("slope".to_string(), Value::Number(c.slope)),
                        ("intercept".to_string(), Value::Number(c.intercept)),
                        ("assays".to_string(), counts(&c.assays)),
                    ])
                })
                .collect();
            let updates = r
                .updates
                .iter()
                .map(|u| {
                    Value::Object(vec![
                        ("row".to_string(), Value::Number(u.row as f64)),
                        ("eligible".to_string(), Value::Number(u.eligible as f64)),
                        (
                            "status".to_string(),
                            Value::String(u.status.label().to_string()),
                        ),
                        (
                            "activeVersion".to_string(),
                            Value::Number(u.active_version as f64),
                        ),
                    ])
                })
                .collect();
            let labels: Vec<&str> = r.status.iter().map(|s| s.label()).collect();
            Value::Object(vec![
                ("calibrations".to_string(), Value::Array(calibrations)),
                ("updates".to_string(), Value::Array(updates)),
                ("version".to_string(), counts(&r.version)),
                ("raw".to_string(), numbers(&r.raw)),
                ("prediction".to_string(), numbers(&r.prediction)),
                ("windowStart".to_string(), counts(&r.window_start)),
                ("status".to_string(), texts(&labels)),
            ])
        })
        .collect();
    Ok(object(vec![
        ("weights", numbers(&weights)),
        (
            "assays",
            Value::Array(matches.iter().map(match_json).collect()),
        ),
        ("analytes", Value::Array(analytes)),
    ]))
}

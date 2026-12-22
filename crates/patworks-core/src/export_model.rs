//! A fitted calibration as standalone Python source, with the checks that
//! travel with it. Port (first cut: PLS, PCR and MLR pipelines, Python only)
//! of `patworks.io.exportModel` and `patworks.io.exportBundle` with their
//! internal `exportPlan`, `exportDomain`, `emitPython` and
//! `bundleVerifier`.
//!
//! The fitted transforms stay separate stages, as in PATworks: combining
//! intercepts can lose small offsets in spectra measured on a large
//! baseline. The preprocessing stages come from
//! [`crate::preprocess::portable`], the model's two from [`model_stages`].
//!
//! [`Domain`] holds the applicability limits of `CalibrationX`: the latent
//! maps and aggregate limits only, never a calibration row. New rows and
//! probes never enter the limits.
//!
//! The source contains numbers and fixed text only. No name, label, unit or
//! other text of the data can reach it: nothing here takes one.

mod python;

use crate::error::{Error, Result};
use crate::influence::{check_agreement, eps_of};
use crate::json::Value;
use crate::latent_diagnostics::{cohort, geometry};
use crate::lstsq::Qr;
use crate::matrix::Mat;
use crate::outliers::{check_confidence, linear_percentile, Latent};
use crate::pls::Pls;
use crate::preprocess::portable::{invalid, Stage};
use crate::svd::svd_econ;

/// The model at the end of an exported pipeline.
#[derive(Clone, Copy)]
pub enum Final<'a> {
    Pls(&'a Pls),
    Pcr(&'a crate::pcr::Pcr),
    Mlr(&'a crate::mlr::Mlr),
}

/// The model's centring (and scaling) and its linear map.
pub fn model_stages(model: Final) -> Result<[Stage; 2]> {
    let (center, scale, linear) = match model {
        Final::Pls(m) => (
            m.x_mean.clone(),
            m.x_std.clone(),
            Stage::Linear {
                bias: m.y_mean,
                gain: m.y_std,
                coef: m.component_coefficients.row(m.num_components - 1).to_vec(),
            },
        ),
        Final::Pcr(m) => (
            m.x_mean.clone(),
            vec![1.0; m.x_mean.len()],
            Stage::Linear {
                bias: m.y_mean,
                gain: 1.0,
                coef: m.coef.clone(),
            },
        ),
        Final::Mlr(m) => (
            m.x_mean.clone(),
            vec![1.0; m.x_mean.len()],
            Stage::Linear {
                bias: m.y_mean,
                gain: 1.0,
                coef: m.coef.clone(),
            },
        ),
    };
    Ok([Stage::Scale { center, scale }.checked()?, linear.checked()?])
}

// ------------------------------------------------------------------ domain

/// The applicability limits of a latent model (PATworks `exportDomain`).
#[derive(Clone, Debug)]
pub struct Domain {
    pub mean: Vec<f64>,
    pub scale: Vec<f64>,
    /// Columns of the projection and the loadings, one after another.
    pub projection: Vec<f64>,
    pub loadings: Vec<f64>,
    pub score_scale: Vec<f64>,
    pub center: Vec<f64>,
    /// V / S of the centred scores, by columns.
    pub leverage_map: Vec<f64>,
    /// T², Q and leverage.
    pub limits: [f64; 3],
    pub components: usize,
    pub rows: usize,
    pub confidence: f64,
    pub t2_definition: &'static str,
}

/// The verification columns after the prediction, in order.
pub const VERIFICATION_COLUMNS: [&str; 10] = [
    "T2",
    "Q",
    "Leverage",
    "T2Limit",
    "QLimit",
    "LeverageLimit",
    "T2Flag",
    "QFlag",
    "LeverageFlag",
    "OutsideDomain",
];

const UNSTABLE: &str =
    "The full latent path is unstable. Fit fewer components before exporting diagnostics.";

impl Domain {
    /// The limits from the calibration rows `x` (model input, in fit order)
    /// at `confidence`, and the ten verification columns of each row of
    /// `probes` (model input; may have no rows).
    pub fn new(
        model: Latent,
        x: &Mat,
        confidence: f64,
        probes: &Mat,
    ) -> Result<(Domain, Vec<[f64; 10]>)> {
        check_confidence(confidence)?;
        let (stored, definition) = match model {
            Latent::Pls(m) => (&m.x_scores, "Native PLS raw score squares divided by fitted training-score variances (N-1 divisor, as HotellingT2), at the model origin."),
            Latent::Pcr(m) if m.options.fit_intercept => (&m.x_scores, "Fitted PCA score sample eigenvalues about the fitted predictor origin."),
            Latent::Pcr(m) => (&m.x_scores, "Quadratic zero-origin score distance using fitted uncentered singular-value second moments /(n-1); not centered-covariance Hotelling inference."),
            _ => return Err(Error::new("patworks:io:ExportDomain", "Domain checks require terminal PLS or PCR.")),
        };
        let (n, a) = (x.rows, stored.cols);
        if n != stored.rows || a == 0 || n <= a {
            return Err(Error::new("patworks:io:ExportCalibration",
                "Supply the original fitting rows in training order, with more rows than fitted factors.",
            ));
        }
        let g = geometry(model);
        if a != g.count || g.valid.iter().any(|v| !v) {
            return Err(Error::new("patworks:io:ExportDomain", UNSTABLE));
        }
        let calibration = cohort(x, &g)?;
        let last = a - 1;
        let (t2, q) = (calibration.t2.column(last), calibration.q.column(last));
        let every = [&calibration.t2, &calibration.q];
        if every.iter().any(|m| m.data.iter().any(|v| !v.is_finite())) {
            return Err(Error::new("patworks:io:ExportDomain", UNSTABLE));
        }
        let scores = calibration.scores;
        check_agreement(
            &scores.data,
            &stored.data,
            a,
            n.max(g.origin.len()),
            "The calibration rows must reproduce every training score in the fitted order.",
        )?;
        // h = 1/n + || (score - centre) V / S ||^2, from the centred scores
        // themselves: the normal equations are neither formed nor inverted.
        let center = scores.column_means();
        let mut centred = scores.clone();
        for i in 0..n {
            for (v, c) in centred.row_mut(i).iter_mut().zip(&center) {
                *v -= c;
            }
        }
        let svd = svd_econ(&centred);
        if svd.s.len() < a || svd.s[last] <= n.max(a) as f64 * eps_of(svd.s[0]) {
            return Err(Error::new(
                "patworks:io:ExportDomain",
                "Centred fitted scores are rank deficient.",
            ));
        }
        let mut leverage_map = Vec::with_capacity(a * a);
        for j in 0..a {
            leverage_map.extend((0..a).map(|i| svd.v.get(i, j) / svd.s[j]));
        }
        let leverage_of = |t: &[f64]| {
            1.0 / n as f64
                + (0..a)
                    .map(|j| {
                        (0..a)
                            .map(|i| (t[i] - center[i]) * leverage_map[j * a + i])
                            .sum::<f64>()
                            .powi(2)
                    })
                    .sum::<f64>()
        };
        let leverage: Vec<f64> = (0..n).map(|i| leverage_of(scores.row(i))).collect();
        let limits = [
            linear_percentile(&t2, confidence),
            linear_percentile(&q, confidence),
            linear_percentile(&leverage, confidence),
        ];
        if leverage_map.iter().chain(&limits).any(|v| !v.is_finite()) {
            return Err(Error::new(
                "patworks:io:ExportDomain",
                "Nonfinite leverage map or calibration limits.",
            ));
        }
        let mut reference = Vec::with_capacity(probes.rows);
        if probes.rows > 0 {
            let test = cohort(probes, &g)?;
            // An independent thin QR value: R' w = t - centre.
            let columns: Vec<Vec<f64>> = (0..a).map(|j| centred.column(j)).collect();
            let r = Qr::new(&columns).r_by_rows();
            for i in 0..probes.rows {
                let t = test.scores.row(i);
                let mut w = vec![0.0; a];
                for j in 0..a {
                    let partial: f64 = (0..j).map(|k| r[k * a + j] * w[k]).sum();
                    w[j] = (t[j] - center[j] - partial) / r[j * a + j];
                }
                let h = 1.0 / n as f64 + w.iter().map(|v| v * v).sum::<f64>();
                let calculated = leverage_of(t);
                if !h.is_finite() || (h - calculated).abs() > 1e-10 * (1.0 + h.abs()) {
                    return Err(Error::new(
                        "patworks:io:ExportDomain",
                        "Leverage is numerically unstable on these probes.",
                    ));
                }
                let metrics = [test.t2.get(i, last), test.q.get(i, last), h];
                if metrics.iter().any(|v| !v.is_finite()) {
                    return Err(Error::new(
                        "patworks:io:ExportDomain",
                        "Probe distances exceed the finite numeric range.",
                    ));
                }
                // A distance at its limit to rounding gives a flag that
                // another program may round the other way.
                let size: f64 = probes
                    .row(i)
                    .iter()
                    .zip(&g.origin)
                    .map(|(v, c)| (v - c).powi(2))
                    .sum();
                let floor = [0.0, size * (64.0 * f64::EPSILON).powi(2), 0.0];
                let mut row = [0.0; 10];
                for k in 0..3 {
                    if (metrics[k] - limits[k]).abs() <= 1e-9 * limits[k].abs() + floor[k] {
                        return Err(Error::new("patworks:io:ExportProbes",
                            format!(
                                "Probe row {i} (0-based) lies on the {} limit to rounding, so its flag cannot be verified. Choose another probe, or export without calibration.",
                                VERIFICATION_COLUMNS[k]
                            ),
                        ));
                    }
                    row[k] = metrics[k];
                    row[3 + k] = limits[k];
                    row[6 + k] = f64::from(u8::from(metrics[k] > limits[k]));
                    row[9] = row[9].max(row[6 + k]);
                }
                reference.push(row);
            }
        }
        let by_columns = |m: &Mat| (0..a).flat_map(|j| m.column(j)).collect::<Vec<f64>>();
        Ok((
            Domain {
                mean: g.origin.clone(),
                scale: g.scale.clone(),
                projection: by_columns(&g.projection),
                loadings: by_columns(&g.loadings),
                score_scale: g.scales.clone(),
                center,
                leverage_map,
                limits,
                components: a,
                rows: n,
                confidence,
                t2_definition: definition,
            },
            reference,
        ))
    }

    /// PATworks' `Domain` summary of the report and the manifest.
    pub fn summary(&self) -> Value {
        let text = |s: &str| Value::String(s.into());
        Value::Object(vec![
            ("Components".into(), Value::Number(self.components as f64)),
            ("CalibrationRows".into(), Value::Number(self.rows as f64)),
            ("Confidence".into(), Value::Number(self.confidence)),
            ("Method".into(), text("calibration-percentile")),
            ("T2Limit".into(), Value::Number(self.limits[0])),
            ("QLimit".into(), Value::Number(self.limits[1])),
            ("LeverageLimit".into(), Value::Number(self.limits[2])),
            (
                "QUnits".into(),
                text("Squared original estimator-input units after fitted preprocessing"),
            ),
            ("T2Definition".into(), text(self.t2_definition)),
            (
                "Interpretation".into(),
                text("A flag requests review. Calibration percentiles give no future coverage guarantee."),
            ),
        ])
    }
}

// ------------------------------------------------------------------ program

/// An exportable calibration: the stages of the whole pipeline (the last two
/// are the model's) on rows of `width` values.
#[derive(Clone, Debug)]
pub struct Program {
    pub width: usize,
    pub stages: Vec<Stage>,
}

/// A sum with a running compensation (Neumaier), as close to Python's
/// `math.fsum` as the check rows need.
fn sum(values: impl Iterator<Item = f64>) -> f64 {
    let (mut total, mut lost) = (0.0f64, 0.0f64);
    for v in values {
        let next = total + v;
        lost += if total.abs() >= v.abs() {
            (total - next) + v
        } else {
            (v - next) + total
        };
        total = next;
    }
    total + lost
}

fn flat(row: &[f64], deviation: &[f64]) -> Option<f64> {
    let scale = deviation.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if scale == 0.0 || row.iter().all(|v| *v == row[0]) {
        return None;
    }
    let sd = scale * (sum(deviation.iter().map(|v| (v / scale).powi(2))) / row.len() as f64).sqrt();
    let largest = row.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    (sd > 1e-12 * largest).then_some(sd)
}

impl Program {
    pub fn new(width: usize, stages: Vec<Stage>) -> Result<Program> {
        // The widths have to chain from the raw row to the one output.
        let mut p = width;
        let count = stages.len();
        for (k, stage) in stages.iter().enumerate() {
            let fits = match stage {
                Stage::Snv => true,
                Stage::Select(c) => c.iter().all(|&j| j < p),
                Stage::Scale { center, scale } => center.len() == p && scale.len() == p,
                Stage::Impute(fill) => fill.len() == p && k == 0,
                Stage::Window {
                    indices,
                    kernel,
                    edges,
                } => {
                    let w = kernel.len();
                    w > 0
                        && indices.len() == p + w - 1
                        && indices.iter().all(|&i| i <= p)
                        && edges.len().is_multiple_of(2 * w)
                        && (edges.is_empty() || p >= w)
                }
                Stage::Scatter { weights, basis } => weights.len() == p && basis.len() == 4 * p,
                Stage::Linear { coef, .. } => coef.len() == p && k + 1 == count,
            };
            if !fits || p == 0 {
                return Err(invalid(&format!("Stage {} does not fit its input.", k + 1)));
            }
            if let Stage::Select(c) = stage {
                p = c.len();
            }
        }
        if count < 2
            || !matches!(stages[count - 1], Stage::Linear { .. })
            || !matches!(stages[count - 2], Stage::Scale { .. })
        {
            return Err(invalid("The last two stages must be the model's."));
        }
        Ok(Program { width, stages })
    }

    /// Whether the pipeline starts with an imputer (NaN marks a gap).
    pub fn accepts_missing(&self) -> bool {
        matches!(self.stages.first(), Some(Stage::Impute(_)))
    }

    /// The exported program's own arithmetic on one row; `None` where it
    /// refuses the row. exportBundle compares it with the engine's
    /// predictions before it writes anything.
    pub fn run(&self, row: &[f64]) -> Option<f64> {
        let gaps = self.accepts_missing();
        if row.len() != self.width || row.iter().any(|v| !(v.is_finite() || gaps && v.is_nan())) {
            return None;
        }
        let mut x = row.to_vec();
        for stage in &self.stages {
            let p = x.len();
            x = match stage {
                Stage::Snv => {
                    let mean = sum(x.iter().map(|v| v / p as f64));
                    let deviation: Vec<f64> = x.iter().map(|v| v - mean).collect();
                    let sd = flat(&x, &deviation)?;
                    deviation.iter().map(|v| v / sd).collect()
                }
                Stage::Select(columns) => columns.iter().map(|&j| x[j]).collect(),
                Stage::Scale { center, scale } => x
                    .iter()
                    .zip(center)
                    .zip(scale)
                    .map(|((v, c), s)| (v - c) / s)
                    .collect(),
                Stage::Impute(fill) => x
                    .iter()
                    .zip(fill)
                    .map(|(v, f)| if v.is_nan() { *f } else { *v })
                    .collect(),
                Stage::Window {
                    indices,
                    kernel,
                    edges,
                } => {
                    let w = kernel.len();
                    let half = edges.len() / (2 * w);
                    let padded: Vec<f64> = indices
                        .iter()
                        .map(|&i| if i == 0 { 0.0 } else { x[i - 1] })
                        .collect();
                    let dot = |a: &[f64], b: &[f64]| sum(a.iter().zip(b).map(|(a, b)| a * b));
                    (0..p)
                        .map(|j| {
                            if j < half {
                                dot(&x[..w], &edges[j * w..(j + 1) * w])
                            } else if j >= p - half {
                                let e = half + j - (p - half);
                                dot(&x[p - w..], &edges[e * w..(e + 1) * w])
                            } else {
                                dot(&padded[j..j + w], kernel)
                            }
                        })
                        .collect()
                }
                Stage::Scatter { weights, basis } => {
                    let mean = sum(x.iter().map(|v| v / p as f64));
                    let deviation: Vec<f64> = x.iter().map(|v| v - mean).collect();
                    flat(&x, &deviation)?;
                    let z: Vec<f64> = x.iter().zip(weights).map(|(v, w)| v * w).collect();
                    let slope = sum(z.iter().zip(&basis[..p]).map(|(a, b)| a * b));
                    let offset = sum(z.iter().zip(&basis[p..2 * p]).map(|(a, b)| a * b));
                    let size = sum(z.iter().zip(&basis[..p]).map(|(a, b)| (a * b).abs()));
                    if slope.abs() <= p as f64 * f64::EPSILON * size {
                        return None;
                    }
                    x.iter().map(|v| (v - offset) / slope).collect()
                }
                Stage::Linear { bias, gain, coef } => {
                    vec![sum(x.iter().zip(coef).map(|(v, c)| v * c)) * gain + bias]
                }
            };
            if x.iter().any(|v| !v.is_finite()) {
                return None;
            }
        }
        Some(x[0])
    }

    /// The standalone Python module (PATworks `emitPython`).
    pub fn python(&self, domain: Option<&Domain>) -> String {
        let has = |test: fn(&Stage) -> bool| self.stages.iter().any(test);
        let mut out = python::HEAD
            .replace(
                "@NOTE@",
                if self.accepts_missing() {
                    python::IMPUTER_NOTE
                } else {
                    ""
                },
            )
            .replace("@WIDTH@", &self.width.to_string());
        let snv = has(|s| matches!(s, Stage::Snv));
        let scatter = has(|s| matches!(s, Stage::Scatter { .. }));
        if snv || scatter {
            out += python::FLAT;
        }
        if snv {
            out += python::SNV;
        }
        if has(|s| matches!(s, Stage::Window { .. })) {
            out += python::WINDOW;
        }
        if scatter {
            out += python::SCATTER;
        }
        out.push('\n');
        // The lines of each stage; the model's two after the split.
        let mut run = Vec::with_capacity(self.stages.len());
        for (k, stage) in self.stages.iter().enumerate() {
            let tag = format!("_S{}", k + 1);
            let mut constant =
                |name: &str, values: String| out += &format!("{tag}_{name} = {values}\n");
            run.push(match stage {
                Stage::Snv => "    x = _snv(x)\n".to_string(),
                Stage::Select(columns) => {
                    constant("KEEP", whole_list(columns));
                    format!("    x = [x[i] for i in {tag}_KEEP]\n")
                }
                Stage::Scale { center, scale } => {
                    constant("OFFSET", list(center));
                    constant("SCALE", list(scale));
                    format!("    x = _checked([(v-c)/s for v,c,s in zip(x,{tag}_OFFSET,{tag}_SCALE)])\n")
                }
                Stage::Impute(fill) => {
                    constant("FILL", list(fill));
                    format!("    x = _checked([s if math.isnan(v) else v for v,s in zip(x,{tag}_FILL)])\n")
                }
                Stage::Window {
                    indices,
                    kernel,
                    edges,
                } => {
                    constant("A", whole_list(indices));
                    constant("B", list(kernel));
                    constant("C", list(edges));
                    format!("    x = _window(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Scatter { weights, basis } => {
                    constant("A", list(weights));
                    constant("B", "0".into());
                    constant("C", list(basis));
                    format!("    x = _scatter(x, {tag}_A, {tag}_B, {tag}_C)\n")
                }
                Stage::Linear { bias, gain, coef } => {
                    constant("COEF", format!("[\n    {},\n]", list(coef)));
                    constant("GAIN", list(&[*gain]));
                    constant("BIAS", list(&[*bias]));
                    format!(
                        "    x = _checked([math.fsum(v*w for v,w in zip(x,col))*g+b\n                  for col,g,b in zip({tag}_COEF,{tag}_GAIN,{tag}_BIAS)])\n"
                    )
                }
            });
        }
        let last = run.split_off(run.len() - 2);
        let mut entry = "predict";
        if domain.is_some() {
            // The exact prefix once, for the output and the diagnostics.
            out += python::FINISH;
            out += &last.concat();
            out += "    return x\n";
            entry = "_prepare";
        } else {
            run.extend(last);
        }
        out += &python::ENTRY.replace("@ENTRY@", entry);
        out += if self.accepts_missing() {
            python::IMPUTER_GUARD
        } else {
            python::GUARD
        };
        out += &run.concat();
        out += "    return x\n";
        out += python::MANY;
        if let Some(d) = domain {
            out.push('\n');
            for (name, values) in [
                ("Mean", &d.mean[..]),
                ("Scale", &d.scale),
                ("Projection", &d.projection),
                ("Loadings", &d.loadings),
                ("ScoreScale", &d.score_scale),
                ("Center", &d.center),
                ("LeverageMap", &d.leverage_map),
                ("Limits", &d.limits),
            ] {
                out += &format!("_D{name} = {}\n", list(values));
            }
            out += &python::ASSESS.replace("@N@", &d.rows.to_string());
        }
        out
    }
}

/// The shortest text that reads back to the same double, always a Python
/// float literal ("1.0", "-0.0", "1e-7").
fn list(values: &[f64]) -> String {
    let items: Vec<String> = values.iter().map(|v| format!("{v:?}")).collect();
    format!("[{}]", items.join(", "))
}

fn whole_list(values: &[usize]) -> String {
    let items: Vec<String> = values.iter().map(usize::to_string).collect();
    format!("[{}]", items.join(", "))
}

// ------------------------------------------------------------------ verifier

/// The error text of every nonfinite refusal of the generated source.
pub const NONFINITE: &str = "Nonfinite input or intermediate result";

/// A bundle's `verify.py` (PATworks `bundleVerifier`): `reference_rows`
/// check rows, the refusal rows when the model accepts gaps, and the
/// tolerances, which live here and not in the manifest.
pub fn verifier(
    width: usize,
    domain: bool,
    gaps: bool,
    reference_rows: usize,
    abs_tol: f64,
    rel_tol: f64,
) -> Result<String> {
    if ![abs_tol, rel_tol]
        .iter()
        .all(|v| v.is_finite() && *v >= 0.0)
    {
        return Err(Error::new(
            "patworks:io:ExportTolerance",
            "AbsTol and RelTol must be finite and nonnegative.",
        ));
    }
    let mut others = "lambda: model.predict_many([row])".to_string();
    let mut extra = "";
    let mut outputs = 1;
    if domain {
        others += ", lambda: model.assess(row)";
        outputs += VERIFICATION_COLUMNS.len();
        extra = r#"            d = model.assess(row)
            if actual != d["output"]:
                raise ValueError("assessment output differs from direct operation")
            actual = actual + [d[k] for k in ("t2", "q", "leverage", "t2_limit", "q_limit",
                "leverage_limit", "t2_flag", "q_flag", "leverage_flag", "outside_domain")]
"#;
    }
    let mut checks = format!("    verify(\"reference.tsv\", {reference_rows}, \"\")\n");
    if gaps {
        checks += &format!("    verify(\"nonfinite.tsv\", 3, \"{NONFINITE}\")\n");
    }
    Ok(python::VERIFY
        .replace("@P@", &width.to_string())
        .replace("@Q@", &outputs.to_string())
        .replace("@ABS@", &format!("{abs_tol:?}"))
        .replace("@REL@", &format!("{rel_tol:?}"))
        .replace("@GAPS@", if gaps { "True" } else { "False" })
        .replace("@EXTRA@", extra)
        .replace("@OTHERS@", &others)
        .replace("@CHECKS@", &checks))
}

#[cfg(test)]
mod tests;

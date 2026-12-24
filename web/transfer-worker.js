// The Calibration transfer card's worker: fits the page's model on its
// calibration rows, a transfer (pw.directStandardization,
// piecewiseDirectStandardization or spectralSpaceTransform) on the transfer
// standards, and predicts the secondary spectra before and after it, away
// from the page, so the page stays usable and Stop can always end a run
// (the page terminates this worker).
//
// What it is sent (transfer-card.js): the model's calibration rows (window,
// exclusions) with their reference values, which the fit needs; the
// primary test rows and the secondary spectra with every reference value
// replaced by NaN. No test reference and no secondary reference ever
// reaches this worker, so nothing computed here can depend on one (each
// job checks that again); RMSEP is computed in the page, with pw.evaluate,
// only when the page may show it.
//
// The "simulate" job builds beer's simulated second instrument, exactly as
// docs/SCRIPT_RECIPES.md and tools/make_transfer_reference.py do.

import * as pw from "./patworks.js";

const ready = pw.load();

const list = (values) => Array.from(values ?? []);

/** A dataset the page posted (a Dataset's own fields), rebuilt here, with its references checked as said. */
function datasetOf(fields, { references, role }) {
  const data = new pw.Dataset(fields);
  if (role && data.roles.some((r) => r !== role)) throw new Error(`Only ${role} rows may be sent here.`);
  if (!references && data.y.some((v) => !Number.isNaN(v))) throw new Error("Reference values were sent where none may be.");
  return data;
}

const TEMPLATES = {
  DirectStandardization: (options) => pw.directStandardization(options),
  PiecewiseDirectStandardization: (options) => pw.piecewiseDirectStandardization(options),
  SpectralSpaceTransform: (options) => pw.spectralSpaceTransform(options),
};

/** README's second instrument: 1.5 nm shift, Gaussian blur SD 1.2 channels, gain 0.97→1.03 along the axis, +0.02. */
export function simulateSecond(d) {
  const ax = Array.from(d.axis);
  const p = ax.length;
  const kern = Array.from({ length: 13 }, (_, k) => Math.exp(-((k - 6) ** 2) / (2 * 1.2 ** 2)));
  const ksum = kern.reduce((a, b) => a + b);
  const s = pw.interpolateAxis({ X: d.X, rows: d.rows, cols: p, axis: ax }, { commonXAxis: ax.map((a) => a - 1.5), method: "linear", left: null, right: null });
  const blur = Array.from({ length: d.rows }, (_, i) => ax.map((_, j) => kern.reduce((v, w, k) => v + (w / ksum) * s.X[i * p + Math.min(p - 1, Math.max(0, j + k - 6))], 0)));
  const gain = ax.map((a) => 0.97 + (0.06 * (a - ax[0])) / (ax[p - 1] - ax[0]));
  const delta = blur.map((r, i) => r.map((v, j) => v - d.X[i * p + j]));
  return pw.addOffset(pw.scaleByFactor(pw.addOffset(d, delta), gain), 0.02);
}

async function simulate() {
  const beer = await pw.datasets.load("beer");
  const second = simulateSecond(beer);
  const { X, y, axis, ...rest } = second;
  return { fields: { ...rest, X, y, axis, name: "simulated second instrument", source: { simulated: "README: 1.5 nm shift, Gaussian blur SD 1.2 channels, gain 0.97-1.03, +0.02" } } };
}

/** A dataset with its variables in the opposite order (axis and every spectrum). */
export function reversed(d) {
  const p = d.cols;
  const X = new Float64Array(d.X.length);
  for (let i = 0; i < d.rows; i++) for (let j = 0; j < p; j++) X[i * p + j] = d.X[i * p + p - 1 - j];
  return new pw.Dataset({ ...d, axis: Float64Array.from(d.axis).reverse(), X });
}

async function transfer(job) {
  const cal = datasetOf(job.primary, { references: true, role: "calibration" });
  const secondary = datasetOf(job.secondary, { references: false });
  const test = job.primaryTest ? datasetOf(job.primaryTest, { references: false, role: "test" }) : null;
  // The secondary spectra on the model's axis: the window (same points), or resampled onto it.
  // (A secondary axis that runs the other way has its columns reversed: no value changes.)
  const aligned =
    job.align.mode === "interpolate"
      ? pw.interpolateAxis(secondary, { commonXAxis: Array.from(cal.axis), method: job.align.method })
      : job.align.reverse
        ? reversed(secondary.window(job.align.from, job.align.to))
        : secondary.window(job.align.from, job.align.to);
  if (aligned.cols !== cal.cols || aligned.axis.some((v, j) => v !== cal.axis[j])) {
    throw new pw.PatworksError("AXIS_MISMATCH", "The secondary spectra are not on the model's axis after windowing; interpolate them onto it.");
  }
  // The transfer standards: ids of the model's calibration rows also in the
  // secondary file (`pool`, primary order), all of them, a list, or
  // Kennard-Stone on the primary spectra of the window as measured, without the
  // model's excluded variables (no reference value is used).
  let ids;
  let selection = null;
  if (job.standards.mode === "ks") {
    const steps = job.standards.ranges ? [pw.selectRange({ ranges: job.standards.ranges })] : [];
    const picked = await pw.selectSamples(cal, { count: job.standards.count, method: "kennard-stone", included: job.standards.pool, steps });
    ids = picked.ids.slice();
    selection = { order: list(picked.order), warnings: picked.warnings ?? [] };
  } else {
    ids = job.standards.ids.slice();
  }
  const template = TEMPLATES[job.method](job.options);
  const fittedTransfer = await template.fit({ primary: cal.select(ids), secondary: aligned.select(ids) });
  // (An error of the model is about its steps, which can be a recipe's: the card says it in its own words.)
  const ofModel = (error) => {
    throw Object.assign(error, { ofModel: true });
  };
  const model = await pw.pipeline(...job.steps).fit(job.withGaps ? new pw.Dataset({ ...cal, X: job.withGaps }) : cal).catch(ofModel);
  try {
    const transformed = await fittedTransfer.transform(aligned);
    const untransferred = await model.predict(aligned).catch(ofModel);
    const transferred = await fittedTransfer.withModel(model).predict(aligned).catch(ofModel);
    const primaryTest = test ? await model.predict(test).catch(ofModel) : null;
    const position = new Map(aligned.ids.map((id, i) => [id, i]));
    const p = aligned.cols;
    const rowsOf = (X, which) => which.map((id) => list(X.subarray(position.get(id) * p, (position.get(id) + 1) * p)));
    const description = fittedTransfer.describe();
    return {
      ids,
      selection,
      description: { ...description, standards: { ...description.standards, axis: { ...description.standards.axis, values: undefined } } },
      warnings: fittedTransfer.warnings ?? [],
      unstableWindows: fittedTransfer.unstableWindows ?? 0,
      axis: list(aligned.axis),
      secondaryIds: aligned.ids.slice(),
      untransferred: list(untransferred.values),
      transferred: list(transferred.values),
      primaryTest: primaryTest ? { ids: primaryTest.ids.slice(), values: list(primaryTest.values) } : null,
      // The standards as the secondary measured them (on the model's axis), and every secondary spectrum after the transfer.
      standardsSecondary: rowsOf(aligned.X, ids),
      transformedX: transformed.X,
    };
  } finally {
    model.dispose();
    fittedTransfer.dispose();
  }
}

const JOBS = { simulate, transfer };

self.onmessage = async ({ data: job }) => {
  const started = performance.now();
  try {
    await ready;
    // For the page checks only (patworksTransfer.slowWorker): a run that takes this long, so Stop can be tried.
    if (job.testDelay > 0) await new Promise((resolve) => setTimeout(resolve, job.testDelay));
    if (!Object.hasOwn(JOBS, job.kind)) throw new Error(`Unknown job "${job.kind}".`);
    const result = await JOBS[job.kind](job);
    self.postMessage({ type: "done", id: job.id, result, ms: performance.now() - started });
  } catch (error) {
    self.postMessage({ type: "failed", id: job.id, code: error?.code ?? null, ofModel: Boolean(error?.ofModel), message: error?.code && !error.ofModel ? `${error.code}: ${error.message}` : (error?.message ?? String(error)) });
  }
};

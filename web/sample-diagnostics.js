// Sample diagnostics of the model on screen, through the public API
// (patworks.js): leverage, studentized residual, Cook's distance, Hotelling
// T², Q and DModX of every row, with the limits the library sets. Used by
// the page's "Sample diagnostics" card, in diagnostics-worker.js (or on the
// page when no worker can start), and by tools/check_page.mjs.
//
// Nothing here is computed in JavaScript: every number is what
// fitted.sampleDiagnostics() and fitted.diagnostics() return for a
// pw.pipeline() fitted on the model's calibration rows.

/**
 * request: {
 *   from, to          the window (axis units, as Dataset.window takes them)
 *   steps             the pipeline's steps (plain objects of pw.snv(), ..., pw.pls())
 *   modelIds          the calibration rows of the model, in study order
 *   excludedIds       calibration rows left out of the model (scored as new samples)
 *   testIds           test rows (scored as new samples)
 *   blankIds          rows whose reference is withheld (blind: the test rows); never read
 *   confidence        of the T², Q and DModX limits (the page's 0.95)
 * }
 * Returns { limits, rows: [{ id, leverage, studentizedResidual, cooksDistance,
 * t2, q, dmodx, archetype }], notes: [{ id, message }] } with one row per id
 * of modelIds, excludedIds and testIds that could be scored, in that order.
 */
export async function computeSampleDiagnostics(pw, dataset, request) {
  let { steps } = request;
  const { from, to, modelIds, excludedIds, testIds, blankIds = [], confidence = 0.95 } = request;
  const windowed = dataset.window(from, to);
  // The references of withheld rows never reach the engine: NaN, as a
  // missing reference ("a missing reference gives NaN in their response columns").
  const blank = new Set(blankIds);
  let data = blank.size ? new pw.Dataset({ ...windowed, y: windowed.y.map((v, i) => (blank.has(windowed.ids[i]) ? NaN : v)) }) : windowed;
  // Spectra with gaps, which the model's first step fills: fitted.sampleDiagnostics() takes complete spectra, so what that step
  // learns from the calibration rows is done first, and the model is the same without it.
  if (steps[0].op === "FittedImputer" && data.X.some(Number.isNaN)) {
    const { Strategy: strategy, AllMissing: allMissing, FillValue: fillValue } = steps[0];
    const imputer = await pw.fittedImputer({ strategy, allMissing, fillValue }).fit(data.select(modelIds));
    data = await imputer.transform(data);
    imputer.dispose();
    steps = steps.slice(1);
  }
  const calibration = data.select(modelIds);
  const fitted = await pw.pipeline(...steps).fit(calibration);
  try {
    const notes = [];
    const others = [...excludedIds, ...testIds];
    // Every other row at once; if one cannot be scored (a spectrum the
    // preprocessing refuses, such as a flat one before SNV), one at a time,
    // so that it alone is left out. A new row's statistics do not depend on
    // the other new rows.
    let scored = others;
    let table;
    let newRows = null;
    try {
      table = await fitted.sampleDiagnostics(data.select([...modelIds, ...others]), { trainingRows: modelIds, confidence });
      if (others.length) newRows = await fitted.diagnostics(data.select(others), { confidence });
    } catch (error) {
      if (!others.length) throw error;
      table = await fitted.sampleDiagnostics(calibration, { trainingRows: modelIds, confidence });
      scored = [];
      const parts = { rows: [], dmodx: [] };
      for (const id of others) {
        try {
          const one = await fitted.sampleDiagnostics(data.select([...modelIds, id]), { trainingRows: modelIds, confidence });
          const two = await fitted.diagnostics(data.select([id]), { confidence });
          parts.rows.push(one.rows[modelIds.length]);
          parts.dmodx.push(two.rows[0]);
          scored.push(id);
          newRows ??= { limits: two.limits, rows: [] };
        } catch (rowError) {
          notes.push({ id, message: String(rowError?.message ?? rowError) });
        }
      }
      table = { ...table, rows: [...table.rows, ...parts.rows] };
      if (newRows) newRows.rows = parts.dmodx;
    }
    const own = await fitted.diagnostics(undefined, { confidence });
    const dmodx = [...own.rows.map((r) => r.dmodx), ...(newRows?.rows ?? []).map((r) => r.dmodx)];
    const ids = [...modelIds, ...scored];
    const rows = ids.map((id, k) => {
      const r = table.rows[k];
      if (r.id !== id) throw new Error(`Sample diagnostics: row ${k} is ${r.id}, expected ${id}.`);
      return {
        id,
        leverage: r.leverage,
        studentizedResidual: r.studentizedResidual,
        cooksDistance: r.cooksDistance,
        t2: r.t2,
        q: r.q,
        dmodx: dmodx[k],
        archetype: r.archetype,
      };
    });
    return {
      confidence,
      limits: {
        // T²: a calibration row against (N-1)²/N Beta⁻¹, a new row against the F limit.
        t2Calibration: table.limits.t2Calibration,
        t2Prediction: table.limits.t2Prediction,
        // Q: Jackson-Mudholkar; DModX: its F limit (fitted.diagnostics()).
        q: table.limits.q,
        dmodx: own.limits.dmodx,
        // Screening lines of sampleDiagnostics: Cook's distance 4/N, |studentized| 2.
        cooksDistance: table.limits.cooksDistance,
        studentized: table.limits.studentized,
        numTraining: table.limits.numTraining,
        components: table.limits.components,
        stableComponents: table.limits.stableComponents,
      },
      rows,
      notes,
    };
  } finally {
    fitted.dispose();
  }
}

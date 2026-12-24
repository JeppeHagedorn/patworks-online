// Runs of a process: what a reference-scan calibration could have predicted
// during one (pw.replayReferenceRun), and which scans represent which sample
// (pw.alignMeasurements). patworks.js loads this file with the first call of
// one of them. No DOM.
//
// Both read tables of scans and samples with times (numbers or Dates); the
// engine (reference_run.rs, align.rs) has the arithmetic.

/** The two functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, adaptationCall, adaptationFail, adaptationOptions, failWith, formatG, isNumber, monitorMatrixInput, monitoringCall, monitoringOptions, nanOf, requireEngine, requireWhole, rowList, shown, spectraInput, spectraOf, viaExtras, xengine }) {
  // ------------------------------------------------------- replayReferenceRun

  const REFERENCE_RUN_DEFAULTS = { referenceScanId: null, minAssays: 4, predictionWindow: 1, libraryVariables: null, scanAxis: null, libraryAxis: null, spectralMethod: "direct", spectralWindow: 1 };

  /** A table as named columns (a list of row objects or an object of columns); names ignore case. */
  function runTable(table, label) {
    const shape = () => adaptationFail("patworks:monitoring:RunColumns", `The ${label} table must be a list of row objects or an object of columns (arrays).`);
    let columns;
    let rows;
    if (Array.isArray(table)) {
      const names = [];
      for (const row of table) {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw shape();
        for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
      }
      columns = Object.fromEntries(names.map((name) => [name, table.map((row) => row[name])]));
      rows = table.length;
    } else if (table && typeof table === "object" && !ArrayBuffer.isView(table) && !(table instanceof Dataset)) {
      columns = { ...table };
      const values = Object.values(columns);
      if (values.some((v) => !Array.isArray(v) && !ArrayBuffer.isView(v))) throw shape();
      if (new Set(values.map((v) => v.length)).size > 1) throw adaptationFail("patworks:monitoring:RunColumns", `Every column of the ${label} table needs one value per row.`);
      rows = values[0]?.length ?? 0;
    } else {
      throw shape();
    }
    const names = Object.keys(columns);
    const twice = names.find((n, k) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== k);
    if (twice !== undefined) throw adaptationFail("patworks:monitoring:RunColumns", `The ${label} table has two columns named ${shown(twice)} (column names ignore case).`);
    const find = (name) => names.find((key) => key.toLowerCase() === name.toLowerCase());
    const record = (i) => Object.fromEntries(names.map((k) => [k, columns[k][i]]));
    return { rows, width: names.length, find, record, get: (name) => Array.from(columns[find(name)] ?? []) };
  }

  function requireRunColumns(t, names, label) {
    const absent = names.filter((name) => !t.find(name));
    if (absent.length) throw adaptationFail("patworks:monitoring:RunColumns", `Missing table columns: ${absent.join(", ")} (the ${label} table).`);
  }

  /** Identifiers as text (strings, or finite numbers as %.17g), present and, with `unique`, distinct. */
  function runIds(values, name, unique = true) {
    const text = values.map((v) => {
      if (typeof v === "string") return v;
      if (typeof v === "number" && Number.isFinite(v)) return formatG(v, 17);
      throw adaptationFail("patworks:monitoring:RunID", `${name} must hold text or finite numbers, one per row; got ${shown(v)}.`);
    });
    if (text.some((t) => t.trim() === "") || (unique && new Set(text).size !== text.length)) throw adaptationFail("patworks:monitoring:RunID", `${name} must be present and unique.`);
    return text;
  }

  /**
   * Replay what a reference-scan calibration could have predicted during one
   * run (patworks.monitoring.replayReferenceRun). Each scan of `intensity`
   * (a dataset, { X, rows, cols } or a list of rows; one row per scan)
   * becomes differential absorbance -log10(X / reference) on the library
   * channels, the `library` (one row per component, or a list of numbers for
   * one; a CLS library fitted by unconstrained least squares) gives its
   * component scores, and each analyte's prediction is slope * score +
   * intercept. Calibration assays
   * refit slope and intercept from the first scan after both their matched
   * scan and their availability; evaluation assays never do.
   *
   * Tables are lists of row objects or objects of columns (names ignore
   * case): `scans` { scanId, scanTime } (times strictly increasing: numbers on
   * one clock, or Dates), `initial` { analyte, component (0-based library
   * row), slope, intercept }, `assays` { assayId, analyte, sampleTime,
   * availableTime, value, role ("calibration" or "evaluation"), optional
   * anchorScanId } ([] for none; null times or values are missing). Options
   * { referenceScanId: null (the first scan), minAssays: 4, predictionWindow:
   * 1 (odd), libraryVariables: null (0-based input columns; null = all),
   * scanAxis, libraryAxis (both or neither), spectralMethod: "direct" or
   * "centered-gradient", spectralWindow: 1 (PATworks' LOESS smoothing above 1
   * is not ported) }.
   *
   * Returns { predictions, calibrations, updates, assays, scans (lists of row
   * objects; rows and channels 0-based, null where PATworks has NaN), reference,
   * referenceIntensity, componentScores, grid, initial, minAssays,
   * endpointWeights }.
   */
  function replayReferenceRun(...args) {
    const run = async (intensity, scans, library, initial, assays, options = {}) => {
      const what = "replayReferenceRun()";
      const o = adaptationOptions(what, options, REFERENCE_RUN_DEFAULTS);
      const x = spectraOf(intensity, "intensity");
      const st = runTable(scans, "scans");
      if (x.rows !== st.rows) throw adaptationFail("patworks:monitoring:RunScans", `Provide one full intensity row per scan (${x.rows} rows, ${st.rows} scans).`);
      requireWhole(what, "predictionWindow", o.predictionWindow, 1);
      if (o.predictionWindow % 2 !== 1) throw adaptationFail("patworks:monitoring:RunWindow", "PredictionWindow must be an odd number of scans.");
      requireWhole(what, "minAssays", o.minAssays, 2);
      requireWhole(what, "spectralWindow", o.spectralWindow, 1);
      if (!["direct", "centered-gradient"].includes(o.spectralMethod)) throw adaptationFail("MATLAB:validators:mustBeMember", `spectralMethod of ${what} must be "direct" or "centered-gradient"; got ${shown(o.spectralMethod)}.`);
      // A flat list of numbers is one library row (MATLAB's S = exp(...) row vector).
      const flatLibrary = (Array.isArray(library) || (ArrayBuffer.isView(library) && !(library instanceof DataView))) && Array.from(library).every((v) => typeof v === "number");
      const lib = spectraOf(flatLibrary ? [Array.from(library)] : library, "library");
      requireRunColumns(st, ["ScanID", "ScanTime"], "scans");
      const scanIds = runIds(st.get("ScanID"), "ScanID");
      // The clock: numbers, or Dates (seconds from the first scan).
      const scanTimes = st.get("ScanTime");
      const dates = scanTimes[0] instanceof Date;
      if (!scanTimes.length || scanTimes[0] === null || scanTimes[0] === undefined || (!dates && typeof scanTimes[0] !== "number") || Number.isNaN(dates ? scanTimes[0].getTime() : scanTimes[0])) {
        throw adaptationFail("patworks:monitoring:RunClock", "Supply a nonempty column of scan times.");
      }
      const origin = dates ? scanTimes[0].getTime() : scanTimes[0];
      const onClock = (values, name) =>
        values.map((t) => {
          if (t === null || t === undefined) return NaN;
          if (dates ? !(t instanceof Date) : typeof t !== "number") throw adaptationFail("patworks:monitoring:RunClock", `Use compatible numeric or Date clocks throughout (${name}).`);
          const v = dates ? (t.getTime() - origin) / 1000 : t - origin;
          if (v === Infinity || v === -Infinity) throw adaptationFail("patworks:monitoring:RunClock", "Times must be finite or missing.");
          return v;
        });
      const clock = onClock(scanTimes, "ScanTime");
      if (clock.some((v, i) => !Number.isFinite(v) || (i > 0 && !(v > clock[i - 1])))) throw adaptationFail("patworks:monitoring:RunClock", "Scan times must be finite and strictly increasing within a run.");
      let ref = 0;
      if (o.referenceScanId !== null) {
        const [id] = runIds([o.referenceScanId], "ReferenceScanID");
        ref = scanIds.indexOf(id);
        if (ref < 0) throw adaptationFail("patworks:monitoring:RunReference", "Unknown reference scan ID.");
      }
      // initial: one row per analyte.
      const it = runTable(initial, "initial");
      requireRunColumns(it, ["Analyte", "Component", "Slope", "Intercept"], "initial");
      const analytes = runIds(it.get("Analyte"), "Analyte");
      const component = it.get("Component");
      if (!component.every((c) => Number.isInteger(c) && c >= 0 && c < lib.rows)) throw adaptationFail("MATLAB:notLessEqual", `Component must name a library row (0-based, below ${lib.rows}); got ${shown(component)}.`);
      const slope = it.get("Slope");
      const intercept = it.get("Intercept");
      if (![...slope, ...intercept].every((v) => typeof v === "number" && Number.isFinite(v))) throw adaptationFail("MATLAB:expectedFinite", "Slope and Intercept must be finite numbers.");
      const list = (v, name) => {
        if (v === null) return new Float64Array(0);
        if ((!Array.isArray(v) && !ArrayBuffer.isView(v)) || !Array.from(v).every((e) => typeof e === "number")) throw adaptationFail("MATLAB:invalidType", `${name} of ${what} must be null or a list of numbers.`);
        return Float64Array.from(v);
      };
      const variables = list(o.libraryVariables, "libraryVariables");
      if (!variables.every((v) => Number.isInteger(v) && v >= 0 && v < x.cols)) throw adaptationFail("MATLAB:notLessEqual", `libraryVariables must be 0-based input columns below ${x.cols}.`);
      const scanAxis = list(o.scanAxis, "scanAxis");
      const libraryAxis = list(o.libraryAxis, "libraryAxis");
      if (o.libraryVariables !== null && !variables.length) throw adaptationFail("MATLAB:expectedNonempty", "libraryVariables must not be empty (null for all input columns).");
      const scored = JSON.parse(
        adaptationCall(() => xengine().referenceRunScores(x.X, x.rows, x.cols, lib.X, lib.rows, lib.cols, ref, variables, scanAxis, libraryAxis, o.spectralMethod === "centered-gradient", o.spectralWindow), "MONITORING_FAILED"),
      );
      // Assays ([] or {} for none).
      const at = runTable(assays, "assays");
      const none = at.width === 0;
      if (!none) requireRunColumns(at, ["AssayID", "Analyte", "SampleTime", "AvailableTime", "Value", "Role"], "assays");
      const m = none ? 0 : at.rows;
      const assayIds = m ? runIds(at.get("AssayID"), "AssayID", false) : [];
      const assayAnalyte = m ? at.get("Analyte").map((v) => (typeof v === "number" && Number.isFinite(v) ? formatG(v, 17) : v)) : [];
      const roles = m ? at.get("Role") : [];
      if (assayAnalyte.some((v) => !analytes.includes(v)) || roles.some((r) => r !== "calibration" && r !== "evaluation")) {
        throw adaptationFail("patworks:monitoring:RunAssays", "Assays require a configured analyte and calibration or evaluation role.");
      }
      if (new Set(assayIds.map((id, i) => JSON.stringify([assayAnalyte[i], id]))).size !== m) throw adaptationFail("patworks:monitoring:RunID", "AssayID must be present and unique within its analyte.");
      const values = m ? at.get("Value") : [];
      if (!values.every((v) => v === null || typeof v === "number")) throw adaptationFail("MATLAB:invalidType", "Value must be a column of numbers (null for a missing result).");
      const sample = m ? onClock(at.get("SampleTime"), "SampleTime") : [];
      const available = m ? onClock(at.get("AvailableTime"), "AvailableTime") : [];
      const anchors = m && at.find("AnchorScanID")
        ? at.get("AnchorScanID").map((v) => {
            if (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v)) || (typeof v === "string" && v.trim() === "")) return -1;
            const [id] = runIds([v], "AnchorScanID");
            const row = scanIds.indexOf(id);
            return row < 0 ? -2 : row;
          })
        : Array(m).fill(-1);
      const order = assayIds.map((_, i) => i).sort((a, b) => (assayIds[a] < assayIds[b] ? -1 : assayIds[a] > assayIds[b] ? 1 : 0));
      const rank = new Float64Array(m);
      order.forEach((i, r) => {
        rank[i] = r > 0 && assayIds[order[r - 1]] === assayIds[i] ? rank[order[r - 1]] : r;
      });
      const k = lib.rows;
      const scores = Float64Array.from(scored.scores.flat(), nanOf);
      const replay = JSON.parse(
        adaptationCall(
          () =>
            xengine().referenceRunReplay(
              Float64Array.from(scored.status),
              scores,
              k,
              Float64Array.from(clock),
              Float64Array.from(component),
              Float64Array.from(slope),
              Float64Array.from(intercept),
              Float64Array.from(assayAnalyte, (a) => analytes.indexOf(a)),
              Float64Array.from(sample),
              Float64Array.from(available),
              Float64Array.from(values, nanOf),
              Uint8Array.from(roles, (r) => (r === "evaluation" ? 1 : 0)),
              Float64Array.from(anchors),
              rank,
              o.minAssays,
              o.predictionWindow,
            ),
          "MONITORING_FAILED",
        ),
      );
      const before = (i) => i < ref;
      const scanRows = scanIds.map((id, i) => ({
        scanId: id,
        scanTime: scanTimes[i],
        invalidChannels: scored.invalidChannels[i],
        status: scored.statusLabel[i],
        referenceScanId: before(i) ? null : scanIds[ref],
        referenceTime: before(i) ? null : scanTimes[ref],
      }));
      const predictions = [];
      const calibrations = [];
      const updates = [];
      replay.analytes.forEach((r, j) => {
        for (let i = 0; i < x.rows; i++) {
          predictions.push({
            scanRow: i,
            scanId: scanIds[i],
            scanTime: scanTimes[i],
            analyte: analytes[j],
            referenceScanId: scanRows[i].referenceScanId,
            referenceTime: scanRows[i].referenceTime,
            version: r.version[i],
            componentScore: scores[i * k + component[j]],
            rawPrediction: nanOf(r.raw[i]),
            prediction: nanOf(r.prediction[i]),
            windowStartRow: r.windowStart[i],
            status: r.status[i],
          });
        }
        r.calibrations.forEach((c, v) =>
          calibrations.push({ analyte: analytes[j], version: v, firstScanRow: c.firstRow, firstScanTime: scanTimes[c.firstRow], component: component[j], slope: c.slope, intercept: c.intercept, assayIds: c.assays.map((a) => assayIds[a]) }),
        );
        r.updates.forEach((u) => updates.push({ analyte: analytes[j], scanRow: u.row, scanTime: scanTimes[u.row], eligibleCount: u.eligible, status: u.status, activeVersion: u.activeVersion }));
      });
      const assayRows = replay.assays.map((a, i) => ({
        ...at.record(i),
        matchRule: a.explicit ? "explicit" : "at or before sample",
        matchedScanRow: a.matchedRow,
        matchedScanId: a.matchedRow === null ? null : scanIds[a.matchedRow],
        matchedScanTime: a.matchedRow === null ? null : scanTimes[a.matchedRow],
        firstEligibleRow: a.firstEligibleRow,
        status: a.status,
      }));
      return {
        predictions,
        calibrations,
        updates,
        assays: assayRows,
        scans: scanRows,
        reference: { scanId: scanIds[ref], scanTime: scanTimes[ref] },
        referenceIntensity: Array.from(x.X.subarray(ref * x.cols, (ref + 1) * x.cols)),
        componentScores: rowList(scores, x.rows, k),
        grid: {
          libraryVariables: scored.variables,
          scanAxis: o.scanAxis === null ? null : Array.from(scanAxis),
          libraryAxis: o.libraryAxis === null ? null : Array.from(libraryAxis),
          basis: scored.basis,
          spectralMethod: o.spectralMethod,
          spectralWindow: o.spectralWindow,
        },
        initial: analytes.map((a, j) => ({ analyte: a, component: component[j], slope: slope[j], intercept: intercept[j] })),
        minAssays: o.minAssays,
        endpointWeights: replay.weights,
      };
    };
    return viaExtras(run, this, args);
  }

  // ------------------------------------------------------ alignMeasurements

  const ALIGN_OPTIONS = ["lag", "timeUnit", "aggregation", "minScans", "minCoverage", "causal", "predictionTimes", "values"];
  const ALIGN_RESERVED = ["CorrectedTime", "WindowStart", "WindowEnd", "NumScans", "Coverage", "Adequate", "Status", "Reason", "UsableFrom", "UpdateStatus"];
  const UNIT_SECONDS = { seconds: 1, minutes: 60, hours: 3600 };

  // A table as named columns: a list of row objects or an object of columns
  // (each an array or typed array). Names match PATworks' case-insensitively
  // (runId for RunID); two names that differ only in case are refused. An
  // empty list of rows is a table of no rows (any column reads as empty);
  // `width` is the number of named columns (0: PATworks' table()).
  function tableColumns(table, label) {
    const shape = () => failWith("patworks:monitoring:AlignColumns", `The ${label} table must be a list of row objects or an object of columns (arrays).`);
    let columns;
    if (Array.isArray(table)) {
      const names = [];
      for (const row of table) {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw shape();
        for (const key of Object.keys(row)) if (!names.includes(key)) names.push(key);
      }
      columns = Object.fromEntries(names.map((name) => [name, table.map((row) => row[name])]));
    } else if (table && typeof table === "object" && !ArrayBuffer.isView(table)) {
      columns = { ...table };
      const values = Object.values(columns);
      if (values.some((v) => !Array.isArray(v) && !ArrayBuffer.isView(v))) throw shape();
      if (new Set(values.map((v) => v.length)).size > 1) throw failWith("patworks:monitoring:AlignColumns", `Every column of the ${label} table needs one value per row.`);
    } else {
      throw shape();
    }
    const names = Object.keys(columns);
    const lower = names.map((n) => n.toLowerCase());
    const twice = names.find((n, k) => lower.indexOf(n.toLowerCase()) !== k);
    if (twice !== undefined) {
      throw failWith("patworks:monitoring:AlignColumns", `The ${label} table has two columns named ${shown(names[lower.indexOf(twice.toLowerCase())])} and ${shown(twice)}: column names ignore case.`);
    }
    const empty = Array.isArray(table) && table.length === 0;
    const rows = empty ? 0 : Array.isArray(table) ? table.length : (Object.values(columns)[0]?.length ?? 0);
    const find = (name) => names.find((key) => key.toLowerCase() === name.toLowerCase());
    return { columns, rows, width: names.length, empty, find, get: (name) => (find(name) ? Array.from(columns[find(name)]) : empty ? [] : undefined) };
  }

  function requireColumns(t, names, label) {
    if (t.empty) return;
    const absent = names.filter((name) => !t.find(name));
    if (absent.length) throw failWith("patworks:monitoring:AlignColumns", `The ${label} table is missing column(s): ${absent.join(", ")}.`);
  }

  // Identifiers as text: strings (not blank) or finite numbers (%.17g).
  function identifierList(values, name) {
    if (values.every((v) => typeof v === "string")) return values;
    if (values.every((v) => isNumber(v))) {
      if (values.some((v) => !Number.isFinite(v))) throw failWith("patworks:monitoring:AlignID", `${name} labels must be real and finite.`);
      return values.map((v) => formatG(v, 17));
    }
    throw failWith("patworks:monitoring:AlignID", `${name} must contain one numeric or text label per sample.`);
  }

  /**
   * patworks.monitoring.alignMeasurements: match samples (offline assays,
   * grab samples) to the scans that represent them. A sample taken at
   * sampleTime matches the sensor time correctedTime = sampleTime - lag; its
   * window is [correctedTime - window/2, correctedTime + window/2) (start
   * included, end excluded), within its own run. `scans` (a list of rows or
   * an object of columns): runId, scanId, scanTime; optional exposureStart and
   * exposureEnd, sequence, excluded. `samples`: runId, sampleId, sampleTime;
   * optional availableTime, role ("calibration" or "evaluation"), value; other
   * columns are kept. Times are numbers (in timeUnit: "seconds", "minutes" or
   * "hours") or Dates throughout; window and lag are numbers in timeUnit.
   * Options (defaults): lag 0, timeUnit "seconds", aggregation "mean" (or
   * "overlap", by exposure overlap), minScans 1, minCoverage 0, causal false
   * (true adds usableFrom, updateStatus and availability; needs
   * availableTime), predictionTimes (with causal: rows of runId and time;
   * default every scan), values (one row per scan: averaged per sample).
   * Returns matched (one row per sample), audit (one row per sample and
   * candidate scan), weights (sparse: [sample, scan, weight] entries, 0-based
   * rows), averaged, availability and settings.
   */
  function alignMeasurements(...args) {
    const run = async (scans, samples, window, options = {}) => {
      requireEngine();
      const o = { lag: 0, timeUnit: "seconds", aggregation: "mean", minScans: 1, minCoverage: 0, causal: false, ...monitoringOptions("alignMeasurements", options, ALIGN_OPTIONS) };
      if (!Object.hasOwn(UNIT_SECONDS, o.timeUnit)) throw failWith("MATLAB:validators:mustBeMember", `timeUnit must be "seconds", "minutes" or "hours"; got ${shown(o.timeUnit)}.`);
      if (!["mean", "overlap"].includes(o.aggregation)) throw failWith("MATLAB:validators:mustBeMember", `aggregation must be "mean" or "overlap"; got ${shown(o.aggregation)}.`);
      if (!isNumber(o.minScans) || !Number.isInteger(o.minScans) || o.minScans < 1) throw failWith("MATLAB:validators:mustBeInteger", `minScans must be a positive whole number; got ${shown(o.minScans)}.`);
      if (!isNumber(o.minCoverage) || !(o.minCoverage >= 0 && o.minCoverage <= 1)) throw failWith("MATLAB:validators:mustBeLessThanOrEqual", `minCoverage must be a number from 0 to 1; got ${shown(o.minCoverage)}.`);
      if (typeof o.causal !== "boolean") throw failWith("MATLAB:validators:mustBeA", "causal must be true or false.");
      const s = tableColumns(scans, "scans");
      const a = tableColumns(samples, "samples");
      requireColumns(s, ["RunID", "ScanID", "ScanTime"], "scans");
      requireColumns(a, ["RunID", "SampleID", "SampleTime"], "samples");
      if (s.rows === 0) throw failWith("patworks:monitoring:AlignClock", "Supply at least one scan.");
      const hasStart = Boolean(s.find("ExposureStart"));
      if (hasStart !== Boolean(s.find("ExposureEnd"))) throw failWith("patworks:monitoring:AlignExposure", "Give both ExposureStart and ExposureEnd, or neither.");
      const hasAvailable = Boolean(a.find("AvailableTime")) || a.empty;
      // A table with no columns (PATworks' default table()) means every scan.
      const hasPredictions = o.predictionTimes !== undefined && o.predictionTimes !== null && tableColumns(o.predictionTimes, "PredictionTimes").width > 0;
      if (hasPredictions && !o.causal) throw failWith("patworks:monitoring:AlignCausal", "PredictionTimes needs Causal=true.");
      const clash = ALIGN_RESERVED.filter((name) => a.find(name));
      if (clash.length) throw failWith("patworks:monitoring:AlignColumns", `The samples table already has output column(s): ${clash.join(", ")}.`);
      // The clock: numbers (in timeUnit) or Dates (seconds from the first scan).
      const scanTimes = s.get("ScanTime");
      const dates = scanTimes[0] instanceof Date;
      if (!dates && !scanTimes.every((t) => t === null || isNumber(t))) throw failWith("patworks:monitoring:AlignClock", "ScanTime must be numbers or Dates.");
      const unit = UNIT_SECONDS[o.timeUnit];
      const origin = dates ? scanTimes[0].getTime() : 0;
      const perUnit = dates ? unit : 1;
      const internal = (values, name) =>
        values.map((t) => {
          if (t === null || t === undefined) return NaN;
          if (dates ? !(t instanceof Date) : !isNumber(t)) throw failWith("patworks:monitoring:AlignClock", `${name} does not use the clock of ScanTime (${dates ? "Dates" : "numbers"}): use numbers or Dates throughout.`);
          return dates ? (t.getTime() - origin) / 1000 : t;
        });
      const back = (v) => (Number.isNaN(v) ? (dates ? null : NaN) : dates ? new Date(origin + v * 1000) : v);
      const span = (value, name, positive) => {
        if (!isNumber(value)) throw failWith("patworks:monitoring:AlignWindow", `${name} must be a real number.`);
        if (!Number.isFinite(value) || (positive && value <= 0)) throw failWith("patworks:monitoring:AlignWindow", positive ? `${name} must be positive and finite.` : `${name} must be finite.`);
        return value * perUnit;
      };
      const lag = span(o.lag, "Lag", false);
      const width = span(window, "The window", true);
      let present = 0;
      const text = {
        scanRun: identifierList(s.get("RunID"), "RunID"),
        scanId: identifierList(s.get("ScanID"), "ScanID"),
        sampleRun: identifierList(a.get("RunID"), "RunID"),
        sampleId: identifierList(a.get("SampleID"), "SampleID"),
      };
      const scanT = internal(scanTimes, "ScanTime");
      let start = [];
      let end = [];
      if (hasStart) {
        present |= 1;
        start = internal(s.get("ExposureStart"), "ExposureStart");
        end = internal(s.get("ExposureEnd"), "ExposureEnd");
      }
      let excluded = [];
      if (s.find("Excluded")) {
        excluded = s.get("Excluded");
        if (!excluded.every((v) => typeof v === "boolean")) throw failWith("patworks:monitoring:AlignColumns", "Excluded must be a logical column.");
        present |= 2;
      }
      let sequence = [];
      if (s.find("Sequence")) {
        sequence = s.get("Sequence");
        if (!sequence.every(isNumber)) throw failWith("patworks:monitoring:AlignID", "Sequence must be a finite numeric column.");
        present |= 4;
      }
      const sampleT = internal(a.get("SampleTime"), "SampleTime");
      let available = [];
      if (hasAvailable) {
        available = internal(a.get("AvailableTime"), "AvailableTime");
        present |= 8;
      }
      if (a.find("Role")) {
        const roles = a.get("Role");
        if (!roles.every((r) => typeof r === "string")) throw failWith("patworks:monitoring:AlignRole", 'Role must be "calibration" or "evaluation" for every sample.');
        text.role = roles;
        present |= 16;
      }
      let sampleValue = [];
      const valueColumn = a.get("Value");
      if (valueColumn && valueColumn.every((v) => v === null || isNumber(v))) {
        sampleValue = valueColumn.map(nanOf);
        present |= 32;
      }
      let predictionTime = [];
      if (hasPredictions) {
        const p = tableColumns(o.predictionTimes, "PredictionTimes");
        requireColumns(p, ["RunID", "Time"], "PredictionTimes");
        text.predictionRun = identifierList(p.get("RunID"), "RunID");
        predictionTime = internal(p.get("Time"), "PredictionTimes.Time");
        present |= 64;
      }
      let values = { data: [], cols: 1 };
      if (o.values !== undefined && o.values !== null) {
        const v = o.values.X ? spectraInput(o.values, "values") : monitorMatrixInput(o.values, "values");
        values = { data: Array.from(v.X ?? v.data), cols: v.cols, rows: v.rows };
        if (values.rows !== s.rows) throw failWith("patworks:monitoring:AlignValues", `Values must have one row per scan (${s.rows} rows).`);
        present |= 128;
      }
      const out = monitoringCall(() =>
        xengine().alignMeasurements(JSON.stringify(text), Float64Array.from(scanT), Float64Array.from(start), Float64Array.from(end), Uint8Array.from(excluded, Number), Float64Array.from(sequence), Float64Array.from(sampleT), Float64Array.from(available), Float64Array.from(sampleValue), Float64Array.from(predictionTime), present, Float64Array.from(values.data), values.cols, lag, width, o.aggregation, o.minScans, o.minCoverage, o.causal),
      );
      let r;
      let averagedData;
      try {
        r = JSON.parse(out.json);
        averagedData = out.averaged;
      } finally {
        out.free();
      }
      const sampleRows = Array.from({ length: a.rows }, (_, i) => Object.fromEntries(Object.keys(a.columns).filter((k) => k !== "__rows").map((k) => [k, a.columns[k][i]])));
      const matched = sampleRows.map((row, i) => {
        const m = {
          ...row,
          correctedTime: back(nanOf(r.correctedTime[i])),
          windowStart: back(nanOf(r.windowStart[i])),
          windowEnd: back(nanOf(r.windowEnd[i])),
          numScans: r.numScans[i],
          coverage: nanOf(r.coverage[i]),
          adequate: r.adequate[i],
          status: r.status[i],
          reason: r.reason[i],
        };
        if (r.usableFrom) {
          m.usableFrom = back(nanOf(r.usableFrom[i]));
          m.updateStatus = r.updateStatus[i];
        }
        return m;
      });
      const scanIds = s.get("ScanID");
      const sampleIds = a.get("SampleID");
      const runs = a.get("RunID");
      const audit = r.audit.map(([i, j, included, weight, overlap, note]) => {
        const row = {
          runId: runs[i],
          sampleId: sampleIds[i],
          scanId: j < 0 ? null : scanIds[j],
          scanRow: j < 0 ? null : j,
          included,
          weight: nanOf(weight),
          overlap: Number.isNaN(nanOf(overlap)) ? NaN : nanOf(overlap) / perUnit,
          scanTime: j < 0 ? back(NaN) : back(scanT[j]),
        };
        if (hasStart) {
          row.exposureStart = j < 0 ? back(NaN) : back(start[j]);
          row.exposureEnd = j < 0 ? back(NaN) : back(end[j]);
        }
        Object.assign(row, {
          sampleTime: back(sampleT[i]),
          correctedTime: back(nanOf(r.correctedTime[i])),
          windowStart: back(nanOf(r.windowStart[i])),
          windowEnd: back(nanOf(r.windowEnd[i])),
          lag: lag / perUnit,
          coverage: nanOf(r.coverage[i]),
          note,
        });
        return row;
      });
      const averaged = present & 128 ? { X: Float64Array.from(averagedData), rows: a.rows, cols: values.cols } : null;
      let availability = null;
      if (r.availability) {
        const runOfScan = s.get("RunID");
        const predictionRuns = hasPredictions ? tableColumns(o.predictionTimes, "PredictionTimes").get("RunID") : null;
        availability = r.availability.map(([, scan, time, ready, pending, latest, latestValue], k) => {
          const row = {
            runId: scan >= 0 ? runOfScan[scan] : predictionRuns[k],
            scanId: scan >= 0 ? scanIds[scan] : null,
            time: back(nanOf(time)),
            numAvailable: ready.length,
            availableSampleIds: ready.map((i) => sampleIds[i]),
            numPending: pending.length,
            pendingSampleIds: pending.map((i) => sampleIds[i]),
            latestSampleId: latest >= 0 ? sampleIds[latest] : null,
          };
          if (present & 32) row.latestValue = nanOf(latestValue);
          return row;
        });
      }
      return {
        matched,
        audit,
        weights: { rows: a.rows, cols: s.rows, entries: r.weights },
        averaged,
        availability,
        settings: {
          lag: lag / perUnit,
          window: width / perUnit,
          timeUnit: o.timeUnit,
          aggregation: o.aggregation,
          minScans: o.minScans,
          minCoverage: o.minCoverage,
          causal: o.causal,
          clock: dates ? "datetime" : "numeric",
          boundary: "[CorrectedTime - Window/2, CorrectedTime + Window/2): start included, end excluded",
        },
      };
    };
    return viaExtras(run, this, args);
  }

  return { replayReferenceRun, alignMeasurements };
}

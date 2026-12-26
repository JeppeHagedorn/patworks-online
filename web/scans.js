// Repeat scans: cosmic rays, detector noise, Hampel details (pw.removeCosmicRays,
// pw.estimateDetectorNoise, pw.hampelDespike). patworks.js loads this file with
// the first call of one of them. No DOM.
//
// No pipeline steps: a repair needs the other scans of its group. Run them
// before modelling, on dark-corrected counts. The engine (cosmic_rays.rs,
// detector_noise.rs) sees one group at a time; groups, tables and refusals
// are here. README.md, "Repeat scans", has every option and field.

/** The three functions, made with what they take from patworks.js, which is the caller. */
export function functions({ Dataset, PatworksError, callback, hampel, labelsOf, oneOf, preprocessError, report, requireFinite, resolveSteps, shown, someOf, viaCopies, viaExtras, w7Error, w7Matrix, w7Number, w7Options, xengine }) {
  /** Codes of PATworks' identifiers in this section; the others are INVALID_OPTION. */
  const SCAN_CODES = {
    CosmicRayGroups: "SHAPE_MISMATCH",
    CosmicRayNonFinite: "NON_FINITE",
    DetectorNoiseGroups: "SHAPE_MISMATCH",
    DetectorNoiseWidth: "SHAPE_MISMATCH",
    DetectorNoiseRepeats: "SHAPE_MISMATCH",
    DetectorNoiseNonFinite: "NON_FINITE",
    DetectorNoiseSaturated: "FIT_FAILED",
    DetectorNoiseTooFew: "FIT_FAILED",
    DetectorNoiseLevels: "FIT_FAILED",
  };

  /** A refusal under the last part of PATworks' identifier. */
  const scanFail = (id, message, details = {}) => new PatworksError(SCAN_CODES[id] ?? "INVALID_OPTION", message, { id: `patworks:preprocessing:${id}`, ...details });

  /** Run an engine call of this section; `where` ("Group a: ") starts the message. */
  function scanCall(run, where = "") {
    try {
      return run();
    } catch (error) {
      const found = /^([\s\S]*) \(patworks:preprocessing:(\w+)\)$/.exec(error?.message ?? "");
      throw found ? scanFail(found[2], where + found[1]) : w7Error(error, "ENGINE_FAILED");
    }
  }

  /** Refuse a number option outside its range: above 0, unless `min` is given. */
  function scanNumber(value, name, { min, max = Infinity, integer = false } = {}) {
    w7Number(value, name, { integer, min });
    if ((min === undefined && value <= 0) || value > max) {
      throw new PatworksError("INVALID_OPTION", `${name} must be over 0${max < Infinity ? ` and at most ${max}` : ""}; got ${shown(value)}.`);
    }
    return value;
  }

  /** A saturation level in counts; Infinity for none. */
  function saturation(value) {
    if (typeof value !== "number" || Number.isNaN(value) || value === -Infinity) {
      throw new PatworksError("INVALID_OPTION", `saturationLevel must be a number (Infinity: no saturation); got ${shown(value)}.`);
    }
    return value;
  }

  /** Refuse spectra with gaps, naming them. */
  function wholeScans(X, rows, cols, name, id) {
    const bad = [];
    for (let i = 0; i < rows; i++) {
      for (let j = i * cols; j < (i + 1) * cols; j++) {
        if (!Number.isFinite(X[j])) {
          bad.push(name(i));
          break;
        }
      }
    }
    if (bad.length) {
      throw scanFail(id, `${bad.length === 1 ? "Spectrum" : "Spectra"} ${bad.join(", ")} ${bad.length === 1 ? "has" : "have"} missing or infinite values. Cut those channels first; a filled value must not be compared with a measured one.`, { ids: bad });
    }
  }

  /** 32 bits that stand for a list of numbers: to see that it was changed, not to protect it. */
  function fingerprint(values) {
    const words = new Uint32Array(values.buffer, values.byteOffset, 2 * values.length);
    let h = 0;
    for (let k = 0; k < words.length; k++) {
      h = Math.imul(h ^ words[k], 0x9e3779b1);
      h ^= h >>> 15;
    }
    return h;
  }

  /** "number" or "string", the kind of every label of a list; else the position of the first that does not fit. */
  function labelKind(list) {
    const kind = typeof list[0];
    for (let i = 0; i < list.length; i++) {
      const good = typeof list[i] === kind && (kind === "number" ? Number.isFinite(list[i]) : kind === "string" && list[i] !== "");
      if (!good) return i;
    }
    return kind;
  }

  /** PATworks' order of distinct labels: numbers by value, text by code units ("10" before "9"). */
  const labelOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /** The groups [{ label, rows }] in the order of their labels, from a list with one label per row, a dataset's own (true), or its column of that name. */
  function scanGroups(groups, rows, dataset, id) {
    let list = groups;
    if (groups === true || typeof groups === "string") {
      if (!dataset) throw scanFail(id, "groups must be a list with one entry per spectrum; only a dataset has groups of its own.");
      try {
        list = labelsOf(dataset, groups, "groups");
      } catch (error) {
        if (error.code === "MISSING_LABEL") throw error;
        const has = dataset.groups ? (dataset.groupName ? `its groups are named "${dataset.groupName}"` : "its groups have no name: use groups: true") : "it has no groups";
        const names = groups !== true && dataset.samples ? `; its columns are ${someOf(dataset.samples.names)}` : "";
        throw scanFail(id, `groups: ${shown(groups)} does not fit this dataset; ${has}${names}.`);
      }
    }
    if (!(Array.isArray(list) || (ArrayBuffer.isView(list) && typeof list.length === "number"))) {
      throw scanFail(id, `groups must be a list with one text or number per spectrum; got ${shown(list)}.`);
    }
    if (list.length !== rows) throw scanFail(id, `groups has ${list.length} ${list.length === 1 ? "entry" : "entries"} for ${rows} spectra.`);
    const kind = labelKind(list);
    if (typeof kind === "number") throw scanFail(id, `groups[${kind}] is ${shown(list[kind])}: every spectrum needs a text or a number, all of the same kind.`);
    const members = new Map();
    for (let i = 0; i < rows; i++) {
      // -0 and 0 are one number, as in a Map.
      if (!members.has(list[i])) members.set(list[i], []);
      members.get(list[i]).push(i);
    }
    return [...members.keys()].sort(labelOrder).map((label) => ({ label: String(label), rows: members.get(label) }));
  }

  const COSMIC_RAY_OPTIONS = {
    groups: undefined, method: "auto", threshold: 5, gain: undefined, readNoise: undefined, readVariance: undefined, sigNu: undefined, noiseModel: undefined,
    width: 1, maxEventWidth: 5, maxNoiseRatio: 3, maxFlagFraction: 0.05, offset: true, saturationLevel: Infinity, detectOnly: false, scanIds: undefined, onProgress: undefined,
  };

  /** { gain, readVariance, noiseSource } of removeCosmicRays: one gain and one read-noise term for every method. */
  function scanNoise(o) {
    const given = ["readNoise", "readVariance", "sigNu"].filter((name) => o[name] !== undefined);
    if (given.length > 1) throw scanFail("CosmicRayNoiseConflict", `Give the read noise once: ${given.join(" and ")} were ${given.length > 2 ? "all" : "both"} given.`);
    if (o.gain !== undefined) scanNumber(o.gain, "gain");
    const term = given.length ? scanNumber(o[given[0]], given[0], { min: 0 }) : 0;
    if (o.noiseModel === undefined) return { gain: o.gain ?? 1, readVariance: given[0] === "readNoise" ? term * term : term, noiseSource: "options" };
    const model = o.noiseModel;
    // A model of dark scans has no gain: NaN, or null once it was saved as JSON.
    const gain = model?.gain ?? NaN;
    if (typeof gain !== "number" || typeof model?.readVariance !== "number" || !Number.isFinite(model.readVariance) || Math.abs(gain) === Infinity) {
      throw scanFail("CosmicRayNoiseModel", "noiseModel must be the result of pw.estimateDetectorNoise.");
    }
    if (gain <= 0) {
      throw scanFail("CosmicRayNoiseModel", `The gain of noiseModel is not positive (${gain.toPrecision(3)}): in those scans the noise does not grow with the counts. Estimate it from raw counts at levels further apart.`);
    }
    if (model.readVariance < 0) {
      throw scanFail("CosmicRayNoiseModel", `The read variance of noiseModel is negative (${model.readVariance.toPrecision(3)}): take the read variance from dark scans.`);
    }
    const twice = [...(o.gain !== undefined && !Number.isNaN(gain) ? ["gain"] : []), ...given];
    if (twice.length) throw scanFail("CosmicRayNoiseConflict", `noiseModel already sets ${twice.join(" and ")}; give either noiseModel or the option.`);
    return { gain: Number.isNaN(gain) ? o.gain ?? 1 : gain, readVariance: model.readVariance, noiseSource: `noiseModel (${typeof model.method === "string" ? model.method : "estimate"})` };
  }

  /** Every option of removeCosmicRays resolved and checked, without groups and scanIds. */
  function cosmicRayOptions(options) {
    if (options && typeof options === "object") {
      for (const key of Object.keys(options)) if (key.toLowerCase() === "xaxis") throw new PatworksError("INVALID_OPTION", "removeCosmicRays takes no xAxis. The axis is the dataset's own.");
    }
    const o = w7Options("removeCosmicRays", options, COSMIC_RAY_OPTIONS);
    oneOf(o.method, "method", ["auto", "pair", "replicates", "ubs"]);
    for (const name of ["offset", "detectOnly"]) if (typeof o[name] !== "boolean") throw new PatworksError("INVALID_OPTION", `${name} must be true or false; got ${shown(o[name])}.`);
    callback(o.onProgress, "onProgress");
    return {
      ...o,
      ...scanNoise(o),
      threshold: scanNumber(o.threshold, "threshold"),
      width: scanNumber(o.width, "width", { min: 0, integer: true }),
      maxEventWidth: scanNumber(o.maxEventWidth, "maxEventWidth", { min: 1, integer: true }),
      maxNoiseRatio: scanNumber(o.maxNoiseRatio, "maxNoiseRatio"),
      maxFlagFraction: scanNumber(o.maxFlagFraction, "maxFlagFraction", { max: 1 }),
      saturationLevel: saturation(o.saturationLevel),
    };
  }

  /** The method for one group: "none" for a scan alone. */
  function groupMethod(asked, label, count) {
    if (count === 1) return "none";
    const method = asked === "auto" ? (count === 2 ? "pair" : "replicates") : asked;
    if (method === "replicates" ? count < 3 : count !== 2) {
      throw scanFail("CosmicRayGroupSize", `method "${method}" needs groups of ${method === "replicates" ? "3 or more" : "2"} scans; group ${label} has ${count}. Use method: "auto".`);
    }
    return method;
  }

  /** Put the rows of every group in the order of `ids` (default: as they stand). */
  function orderScans(groups, ids, rows) {
    if (ids === undefined) return;
    if (!(Array.isArray(ids) || (ArrayBuffer.isView(ids) && typeof ids.length === "number")) || ids.length !== rows) {
      throw scanFail("CosmicRayScanIDs", `scanIds must be a list with one text or number per spectrum (${rows}).`);
    }
    const kind = labelKind(ids);
    if (typeof kind === "number") throw scanFail("CosmicRayScanIDs", `scanIds[${kind}] is ${shown(ids[kind])}: every spectrum needs a text or a number, all of the same kind.`);
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) throw scanFail("CosmicRayScanIDs", `scanIds must differ inside the dataset; ${JSON.stringify(id)} is given twice.`);
      seen.add(id);
    }
    for (const group of groups) group.rows.sort((a, b) => labelOrder(ids[a], ids[b]));
  }

  /** What became of one scan, as PATworks' Scans table says it. */
  function disposition(method, groupReason, mismatch, reasons, flagged, detectOnly) {
    if (method === "none") return ["incomplete", "IncompleteGroup"];
    if (groupReason) return ["review", groupReason];
    if (mismatch) return ["review", "GlobalMismatch"];
    if (reasons.size) return ["review", [...reasons].sort(labelOrder).join(",")];
    return [flagged ? (detectOnly ? "flagged" : "corrected") : "unchanged", ""];
  }

  /**
   * Repair cosmic-ray spikes by comparing repeat scans of the same material
   * channel by channel (patworks.preprocessing.removeCosmicRays): a narrow
   * positive excursion of one scan takes the value of the others. Options:
   * groups, required: one text or number per row that says which rows are
   * repeat scans of one material (true or a name: the dataset's own groups);
   * method "auto" | "pair" | "replicates" | "ubs"; the noise in counts as gain
   * (1) and one of readNoise (an SD), readVariance, sigNu (variances), or as
   * noiseModel from estimateDetectorNoise; threshold (5), width (1),
   * maxEventWidth (5), maxNoiseRatio (3), maxFlagFraction (0.05), offset
   * (true), saturationLevel (Infinity), detectOnly (false), scanIds (the order
   * inside a group), onProgress.
   *
   * Returns { dataset, scans, events, changes, thresholds, warnings,
   * inspect(row) }: a repaired copy (the same X when nothing was replaced), one
   * entry per row, one per run of channels (the ten highest of a scan that does
   * not follow its group), typed lists of the flagged channels, and one scan's
   * limit and score over all channels. Repaired scans are no longer
   * independent: take repeatability from the raw ones, and keep repeat scans in
   * one role and one fold.
   */
  function removeCosmicRays(...args) {
    const watched = args[1] && typeof args[1] === "object" ? Object.keys(args[1]).find((key) => key.toLowerCase() === "onprogress" && args[1][key] !== undefined) : undefined;
    if (watched === undefined) {
      // No wait: the spectra are read before the call returns.
      const run = async (dataset, options) => {
        const work = repairScans(dataset, options);
        let step = work.next();
        while (!step.done) step = work.next();
        return step.value;
      };
      return viaExtras(run, this, args);
    }
    const run = async (dataset, options) => {
      const work = repairScans(dataset, options);
      let step = work.next();
      while (!step.done) {
        await report(options[watched], step.value);
        step = work.next();
      }
      return step.value;
    };
    // Between two calls of onProgress the caller could change the spectra.
    return viaCopies(run, this, args);
  }

  /** The work of removeCosmicRays: yields its progress after each group, returns its result. */
  function* repairScans(dataset, options = {}) {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "removeCosmicRays needs a dataset.");
    const o = cosmicRayOptions(options);
    if (o.groups === undefined || o.groups === null) {
      throw new PatworksError("INVALID_OPTION", "removeCosmicRays needs groups: one entry per spectrum that says which spectra are repeat scans of the same material.");
    }
    const { X, rows, cols, ids, axis } = dataset;
    const groups = scanGroups(o.groups, rows, dataset, "CosmicRayGroups");
    orderScans(groups, o.scanIds, rows);
    if (cols < 3) throw scanFail("CosmicRayChannels", `At least 3 channels are needed; there ${cols === 1 ? "is" : "are"} ${cols}.`);
    for (const group of groups) group.method = groupMethod(o.method, group.label, group.rows.length);
    wholeScans(X, rows, cols, (i) => ids[i], "CosmicRayNonFinite");
    const engineOptions = (method) =>
      JSON.stringify({ method, threshold: o.threshold, gain: o.gain, readVariance: o.readVariance, width: o.width, maxEventWidth: o.maxEventWidth, maxNoiseRatio: o.maxNoiseRatio, maxFlagFraction: o.maxFlagFraction, offset: o.offset, saturationLevel: o.saturationLevel });
    /** One group compared: { print, facts, changes, replacements, limit, score }. `detail` is the position of a scan in the group, or -1. */
    const compare = (group, detail = -1) => {
      const m = group.rows.length;
      const scans = new Float64Array(m * cols);
      group.rows.forEach((row, k) => scans.set(X.subarray(row * cols, (row + 1) * cols), k * cols));
      const print = fingerprint(scans);
      if (detail >= 0 && print !== group.print) throw new PatworksError("STALE_HANDLE", "The spectra were changed after removeCosmicRays; run it again to inspect them.");
      const found = scanCall(() => xengine().CosmicRayGroup.repair(scans, m, cols, engineOptions(group.method), detail), `Group ${group.label}: `);
      const out = { print, facts: JSON.parse(found.facts), changes: found.changes, replacements: found.replacements, limit: found.limit, score: found.score };
      found.free();
      return out;
    };

    const scans = new Array(rows);
    const events = [];
    const perRow = new Array(rows); // the flagged channels of a row: { columns, values, donors, counts }
    const unfitted = [];
    const noisy = []; // the noise ratio of every refused scan that differs from its group by clearly more than the noise
    for (const [g, group] of groups.entries()) {
      const alone = group.method === "none";
      const { print, facts, changes, replacements } = alone ? { facts: { reason: "", scans: [{}], events: [] }, changes: [], replacements: [] } : compare(group);
      group.print = print;
      const count = replacements.length;
      const reasons = group.rows.map(() => new Set());
      for (const { scan, first, last, peak, peakScore, repairFirst, repairLast, reason, donors } of facts.events) {
        const row = group.rows[scan];
        if (reason) reasons[scan].add(reason);
        events.push({
          row, id: ids[row], group: group.label, method: group.method, first, last, peak, firstAxis: axis[first], lastAxis: axis[last], peakAxis: axis[peak], width: last - first + 1,
          peakScore: peakScore ?? NaN, repairFirst, repairLast, action: reason ? "review" : o.detectOnly ? "flagged" : "replaced", reason, donors: donors.map((d) => ids[group.rows[d]]),
        });
      }
      let at = 0;
      group.rows.forEach((row, scan) => {
        const start = at;
        while (at < count && changes[at] === scan) at++;
        const donors = Uint32Array.from(changes.subarray?.(2 * count + start, 2 * count + at) ?? [], (d) => group.rows[d]);
        if (at > start) perRow[row] = { columns: changes.subarray(count + start, count + at), values: replacements.subarray(start, at), donors, counts: changes.subarray(3 * count + start, 3 * count + at) };
        const fact = facts.scans[scan];
        const flagged = at - start;
        const [state, reason] = disposition(group.method, facts.reason, fact.mismatch, reasons[scan], flagged, o.detectOnly);
        scans[row] = {
          row, id: ids[row], group: group.label, method: group.method, scale: fact.scale ?? NaN, offset: fact.offset ?? NaN, offsetFitted: fact.offsetFitted ?? false, noiseRatio: fact.noiseRatio ?? NaN,
          flagged, replaced: o.detectOnly ? 0 : flagged, review: fact.review ?? 0, disposition: state, reason,
        };
        if (fact.mismatch && fact.noiseRatio > Math.min(1.5, o.maxNoiseRatio)) noisy.push(fact.noiseRatio);
      });
      if (o.offset && !alone && group.method !== "ubs" && !facts.reason && facts.scans.some((scan) => !scan.offsetFitted)) unfitted.push(group.label);
      yield { stage: "groups", done: g + 1, total: groups.length };
    }

    let total = 0;
    for (const found of perRow) total += found?.columns.length ?? 0;
    const changes = {
      row: new Uint32Array(total), column: new Uint32Array(total), original: new Float64Array(total), replacement: new Float64Array(total),
      donor: new Uint32Array(total), donorCount: new Uint32Array(total), replaced: new Uint8Array(total).fill(o.detectOnly ? 0 : 1),
    };
    const repaired = total && !o.detectOnly ? Float64Array.from(X) : X;
    let at = 0;
    perRow.forEach((found, row) => {
      changes.row.fill(row, at, at + found.columns.length);
      changes.column.set(found.columns, at);
      changes.replacement.set(found.values, at);
      changes.donor.set(found.donors, at);
      changes.donorCount.set(found.counts, at);
      found.columns.forEach((column, k) => {
        changes.original[at + k] = X[row * cols + column];
        if (!o.detectOnly) repaired[row * cols + column] = found.values[k];
      });
      at += found.columns.length;
    });

    const warnings = [];
    const mixed = groups.filter((group) => new Set(group.rows.map((row) => dataset.roles[row])).size > 1);
    if (mixed.length) {
      const roles = [...new Set(mixed.flatMap((group) => group.rows.map((row) => dataset.roles[row])))];
      const one = mixed.length === 1;
      warnings.push(
        `${one ? "Group" : "Groups"} ${someOf(mixed.map((group) => group.label))} ${one ? "has" : "have"} scans in ${roles.join(" and ")}: a repaired ${roles.includes("test") ? "test " : ""}scan then holds values of ${roles.includes("test") && roles.includes("calibration") ? "a calibration scan" : "a scan in another role"}. Keep repeat scans in one role.`,
      );
    }
    if (unfitted.length) {
      warnings.push(`${unfitted.length === 1 ? "Group" : "Groups"} ${someOf(unfitted)}: the offset between the scans could not be told from their scale (too little structure above the noise), so the line goes through zero. If they differ by an offset all the same, or the background changed between them, a strong narrow band can be taken for a cosmic ray: look at the events there.`);
    }
    if (noisy.length) {
      const middle = noisy.sort((a, b) => a - b)[noisy.length >> 1];
      const limit = `the limit is ${shown(o.maxNoiseRatio)}${middle > o.maxNoiseRatio ? "" : `, but more than ${shown(+(100 * o.maxFlagFraction).toPrecision(3))} % of the channels are over the threshold`}`;
      warnings.push(
        `${noisy.length} of ${rows} scans differ from their group by more than the noise of gain ${shown(+o.gain.toPrecision(3))} and read noise ${shown(+Math.sqrt(o.readVariance).toPrecision(3))} (noise ratio ${middle.toPrecision(3)}; ${limit}), so nothing in them was repaired. If most scans do, the gain or the read noise is too low for these data: measure them with estimateDetectorNoise, or raise them until noiseRatio is near 1.`,
      );
    }
    const thresholds = {
      method: o.method, threshold: o.threshold, supportThreshold: o.threshold / 2, gain: o.gain, readVariance: o.readVariance, readNoise: Math.sqrt(o.readVariance), noiseSource: o.noiseSource,
      width: o.width, maxEventWidth: o.maxEventWidth, maxNoiseRatio: o.maxNoiseRatio, maxFlagFraction: o.maxFlagFraction, offset: o.offset, saturationLevel: o.saturationLevel, detectOnly: o.detectOnly,
    };
    // Counts, not values: the caller still has the spectra as they were, and `changes` lists every value.
    const note = {
      op: "removeCosmicRays",
      options: { ...thresholds, saturationLevel: o.saturationLevel === Infinity ? null : o.saturationLevel },
      groups: groups.length, scans: rows, replaced: o.detectOnly ? 0 : total, review: scans.filter((scan) => scan.disposition === "review").length,
    };
    const inspect = (row) => {
      if (!Number.isInteger(row) || row < 0 || row >= rows) throw new PatworksError("UNKNOWN_ROW", `inspect() takes a row from 0 to ${rows - 1}; got ${shown(row)}.`);
      const group = groups.find((g) => g.rows.includes(row));
      const out = { row, id: ids[row], limit: new Float64Array(cols).fill(NaN), score: new Float64Array(cols).fill(NaN), flagged: new Uint8Array(cols), replaced: new Uint8Array(cols), review: new Uint8Array(cols), replacement: new Float64Array(cols).fill(NaN) };
      if (group.method === "none") return out;
      // The spectra are read again, not kept: compare() refuses others than it saw first.
      const scan = group.rows.indexOf(row);
      const { facts, limit, score } = compare(group, scan);
      out.limit = limit;
      out.score = score;
      perRow[row]?.columns.forEach((column, k) => {
        out.flagged[column] = 1;
        out.replaced[column] = o.detectOnly ? 0 : 1;
        out.replacement[column] = perRow[row].values[k];
      });
      for (const event of facts.events) if (event.scan === scan && event.reason) out.review.fill(1, event.first, event.last + 1);
      return out;
    };
    const source = { ...dataset.source, repairs: [...(dataset.source?.repairs ?? []), note] };
    return { dataset: new Dataset({ ...dataset, X: repaired, source }), scans, events, changes, thresholds, warnings, inspect };
  }

  /**
   * The noise of a counting detector (patworks.preprocessing.
   * estimateDetectorNoise): a scan at L dark-corrected counts has variance
   * gain L + readVariance. method "darks" (default) takes two or more dark
   * scans and gives readVariance and meanDark; "photonTransfer" takes repeat
   * scans of stable materials at several levels, with groups, dark (a spectrum
   * to subtract) and readVariance (fixed), and gives the gain too. Also
   * threshold (5) and saturationLevel (Infinity). `spectra` is a dataset, a
   * list of rows, or { X, rows, cols }. The frozen result has the estimates
   * with their standard errors, the checks, warnings, and points(): every
   * group and channel. It goes to removeCosmicRays as noiseModel.
   */
  function estimateDetectorNoise(...args) {
    const run = async (spectra, options = {}) => {
      const o = w7Options("estimateDetectorNoise", options, { method: "darks", groups: undefined, dark: undefined, readVariance: undefined, threshold: 5, saturationLevel: Infinity });
      oneOf(o.method, "method", ["darks", "photonTransfer"]);
      const threshold = scanNumber(o.threshold, "threshold");
      const saturationLevel = saturation(o.saturationLevel);
      const dataset = spectra instanceof Dataset ? spectra : null;
      const { X, rows, cols } = w7Matrix(spectra, "spectra");
      if (!rows || !cols) throw scanFail("DetectorNoiseInput", "estimateDetectorNoise needs spectra: one row per scan.");
      wholeScans(X, rows, cols, (i) => (dataset ? dataset.ids[i] : `${i + 1}`), "DetectorNoiseNonFinite");
      if (rows < 2) throw scanFail("DetectorNoiseRepeats", "At least two repeat scans are needed; there is 1.");
      const darks = o.method === "darks";
      let groups = null;
      let found;
      if (darks) {
        const extra = ["groups", "dark", "readVariance"].filter((name) => o[name] !== undefined);
        if (extra.length) throw scanFail("DetectorNoiseOption", `${extra.join(" and ")} ${extra.length > 1 ? "apply" : "applies"} to method: "photonTransfer" only.`);
        found = scanCall(() => xengine().DetectorNoise.darks(X, rows, cols, threshold, saturationLevel));
      } else {
        groups = o.groups === undefined ? [{ label: "1", rows: Array.from({ length: rows }, (_, i) => i) }] : scanGroups(o.groups, rows, dataset, "DetectorNoiseGroups");
        const single = groups.find((group) => group.rows.length < 2);
        if (single) throw scanFail("DetectorNoiseRepeats", `Group ${single.label} has one scan; each group needs at least two.`);
        const index = new Uint32Array(rows);
        groups.forEach((group, g) => group.rows.forEach((row) => (index[row] = g)));
        let dark = new Float64Array(0);
        if (o.dark !== undefined) {
          if (!(Array.isArray(o.dark) || (ArrayBuffer.isView(o.dark) && typeof o.dark.length === "number")) || !Array.prototype.every.call(o.dark, Number.isFinite)) {
            throw scanFail("DetectorNoiseInput", "dark must be one spectrum of finite numbers, such as the meanDark of dark scans.");
          }
          if (o.dark.length !== cols) throw scanFail("DetectorNoiseWidth", `dark has ${o.dark.length} values; the spectra have ${cols} channels.`);
          dark = Float64Array.from(o.dark);
        }
        const fixed = o.readVariance === undefined ? NaN : scanNumber(o.readVariance, "readVariance", { min: 0 });
        found = scanCall(() => xengine().DetectorNoise.photonTransfer(X, rows, cols, index, dark, fixed, threshold, saturationLevel));
      }
      const facts = JSON.parse(found.facts);
      const { level, variance, fitted } = found;
      const reasons = new Map(JSON.parse(found.reasons));
      const meanDark = darks ? found.meanDark : null;
      found.free();
      const flagged = [];
      for (let k = 0; k < (facts.hits?.length ?? 0); k += 2) flagged.push(Object.freeze({ row: facts.hits[k], column: facts.hits[k + 1] }));
      const numbers = (values) => values && Object.freeze(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value ?? NaN])));
      const fixed = !darks && o.readVariance !== undefined;
      const gain = facts.gain ?? NaN;
      const gainSE = facts.gainSE ?? NaN;
      // Coefficients from the read variance (unless it is fixed) to the gain.
      const fit = facts.fit && Object.freeze({
        coefficientNames: Object.freeze(fixed ? ["gain"] : ["readVariance", "gain"]),
        coefficients: Object.freeze(fixed ? [gain] : [facts.readVariance, gain]),
        coefficientSE: Object.freeze(fixed ? [gainSE] : [facts.readVarianceSE, gainSE]),
        ...facts.fit,
      });
      const points = () =>
        Array.from(level, (value, k) => {
          const group = darks ? null : groups[Math.floor(k / cols)];
          const reason = reasons.get(k) ?? "";
          return { group: darks ? "darks" : group.label, column: k % cols, level: value, variance: variance[k], degreesOfFreedom: (darks ? rows : group.rows.length) - 1, fitted: fitted[k], used: reason === "", reason };
        });
      return Object.freeze({
        method: o.method,
        gain,
        gainSE,
        readVariance: facts.readVariance,
        readVarianceSE: facts.readVarianceSE,
        readNoise: Math.sqrt(Math.max(facts.readVariance, 0)),
        readVarianceFixed: fixed,
        degreesOfFreedom: facts.degreesOfFreedom,
        acquisitions: rows,
        channels: cols,
        used: facts.used,
        meanDark,
        flagged: Object.freeze(flagged),
        spread: numbers(facts.spread) ?? null,
        fit: fit ?? null,
        curvature: numbers(facts.curvature) ?? null,
        scaleCheck: facts.scaleCheck ? numbers({ ...facts.scaleCheck, scales: Object.freeze(facts.scaleCheck.scales.map((v) => v ?? NaN)) }) : null,
        threshold,
        saturationLevel,
        assumptions: Object.freeze(facts.assumptions),
        warnings: Object.freeze(facts.warnings),
        points,
      });
    };
    return viaExtras(run, this, args);
  }

  /** Values the Hampel filter reads in one engine call. */
  const HAMPEL_BLOCK = 2 ** 20;

  /**
   * The Hampel filter with the list of what it changed (PATworks'
   * HampelFilter.despike). Options as pw.hampel(). Returns { dataset, replaced:
   * [{ id, row, column, axis, original, localMedian, robustSigma }] }; the new
   * value is localMedian. It looks along one scan and cuts narrow bands as well
   * as spikes: with repeat scans use removeCosmicRays.
   */
  function hampelDespike(...args) {
    const run = async (dataset, options = {}) => {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "hampelDespike needs a dataset.");
      // The step's own reading of the options.
      const [{ Window: window, Threshold: threshold, MinDeviation: minDeviation }] = resolveSteps([hampel(options)]);
      requireFinite(dataset);
      const { X, rows, cols, ids, axis } = dataset;
      const replaced = [];
      let repaired = X;
      const block = Math.max(1, Math.floor(HAMPEL_BLOCK / cols));
      for (let start = 0; start < rows; start += block) {
        const part = X.subarray(start * cols, Math.min(rows, start + block) * cols);
        let found;
        try {
          found = xengine().HampelPoints.find(part, cols, window, threshold, minDeviation);
        } catch (error) {
          throw preprocessError(error, dataset);
        }
        const { at, values } = found;
        found.free();
        if (at.length && repaired === X) repaired = Float64Array.from(X);
        for (let k = 0; k < at.length; k += 2) {
          const row = start + at[k];
          const column = at[k + 1];
          replaced.push({ id: ids[row], row, column, axis: axis[column], original: X[row * cols + column], localMedian: values[k], robustSigma: values[k + 1] });
          repaired[row * cols + column] = values[k];
        }
      }
      return { dataset: new Dataset({ ...dataset, X: repaired }), replaced };
    };
    return viaExtras(run, this, args);
  }

  return { removeCosmicRays, estimateDetectorNoise, hampelDespike };
}

// Steps that read columns about the samples, of the rows they are fitted on and
// of the rows they are applied to (pw.loadingSpaceStandardizationStep()): what
// patworks.js needs of a fitted one. It loads this file with the first fit. The
// arithmetic of LSS is the engine's (lss.rs, in the extras module). No DOM.

export function functions({ PatworksError, adaptationCall, adaptationFail, columnNumbers, columnSamples, nuisanceValues, sameAxis, sampleCodes, someOf, xengine }) {
  // -------------------------------------- loading space standardization

  const LSS = "loadingSpaceStandardizationStep()";
  const needs = `${LSS} needs the temperature of every spectrum.`;

  /** The spectra of xExternal on the `cols` columns that reach the step; `measured` says which of the data's they are. */
  function externalSpectra(xExternal, cols, axis, measured) {
    const values = nuisanceValues.get(xExternal);
    const { rows, cols: width } = xExternal;
    const { kept } = measured;
    const whole = width === measured.axis.length && (!xExternal.axis || sameAxis(xExternal.axis, measured.axis));
    // Columns chosen before the step are chosen here too; computed ones have no place in the data.
    if (whole && kept) {
      if (kept.length === width && kept.every((j, k) => j === k)) return values;
      return Float64Array.from({ length: rows * kept.length }, (_, k) => values[Math.floor(k / kept.length) * width + kept[k % kept.length]]);
    }
    if (width === cols && (!xExternal.axis || sameAxis(xExternal.axis, axis))) return values;
    const said = (n, on) => `${n} variables${on ? `, ${on[0]} to ${on[n - 1]}` : ""}`;
    throw adaptationFail("patworks:adaptation:ExternalWidth", `xExternal of ${LSS} must have the variables of the data: it has ${said(width, xExternal.axis)}, and the spectra that reach the step have ${said(cols, axis)}.`);
  }

  function fitLss(step, { X, rows, cols, axis, dataset, measured }) {
    const { xExternal, temperatureField, sampleIDField, extrapolation } = step;
    const design = xExternal
      ? { X: externalSpectra(xExternal, cols, axis, measured), rows: xExternal.rows, temperature: step.externalTemperature, samples: sampleCodes(step.externalSampleIDs, xExternal.rows, "externalSampleIDs") }
      : { X, rows, temperature: columnNumbers(dataset, temperatureField, `${needs} Without xExternal the rows it is fitted on are its designed set.`) };
    design.samples ??= sampleCodes(columnSamples(dataset, sampleIDField, `${LSS} needs to know which spectra are of one sample (sampleIDField). Without xExternal the rows it is fitted on are its designed set.`), rows, sampleIDField);
    const own = xExternal ? "" : ` The designed set is the rows the step was fitted on: in a cross-validation hold out whole samples (withGroups("${sampleIDField}") and { method: "groups" }), or give a designed set as xExternal.`;
    let model;
    try {
      model = adaptationCall(
        () => xengine().LssModel.fit(design.X, design.rows, cols, design.samples, Float64Array.from(design.temperature), step.numComponents, step.polynomialOrder, step.referenceTemperature ?? NaN, extrapolation, step.levelTolerance),
        "FIT_FAILED",
      );
    } catch (error) {
      if (!own || !/:(IncompleteDesign|TooFewLevels)$/.test(error.details?.id)) throw error;
      throw new PatworksError(error.code, error.message.replace(/(?= \(patworks:[\w:]+\)$)/, own), error.details);
    }
    const details = { designSource: xExternal ? "XExternal" : "X", ...JSON.parse(model.details) };
    const [low, high] = details.temperatureRange;
    let first = null; // what was said of the rows it was fitted on
    return {
      details,
      rowWarnings: [],
      get warnings() {
        return first ?? [];
      },
      transform(X, rows, data) {
        const temperature = Float64Array.from(columnNumbers(data, temperatureField, needs));
        const outside = data.ids.filter((_, i) => temperature[i] < low || temperature[i] > high);
        this.rowWarnings = [];
        if (outside.length && extrapolation !== "allow") {
          const id = "patworks:adaptation:TemperatureOutOfRange";
          const range = temperature.reduce(([a, b], t) => [Math.min(a, t), Math.max(b, t)], [Infinity, -Infinity]);
          const text = `${outside.length} ${outside.length > 1 ? "spectra have" : "spectrum has"} a ${temperatureField} outside the designed range (${low} to ${high}): ${someOf(outside)}; observed ${range.join(" to ")}.`;
          if (extrapolation === "error") throw Object.assign(adaptationFail(id, `${text} Set extrapolation: "warn" or "allow" to extrapolate.${own}`), { details: { id, ids: outside } });
          this.rowWarnings = [`${text} The loading polynomials are extrapolated. (${id})`];
        }
        first ??= this.rowWarnings;
        const out = adaptationCall(() => model.transform(X, rows, temperature), "TRANSFORM_FAILED");
        try {
          return out.X;
        } finally {
          out.free();
        }
      },
      free: () => model.free(),
    };
  }

  return {
    steps: {
      LoadingSpaceStandardization: { fit: fitLss, notExported: "reads the temperature of every spectrum, which the exported program does not take. Correct the spectra with fitSteps() first, and export a pipeline that is fitted on the corrected ones." },
    },
  };
}

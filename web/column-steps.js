// Steps that read columns about the samples, of the rows they are fitted on and
// of the rows they are applied to (pw.loadingSpaceStandardizationStep(),
// pw.metadataFunctionStep(), pw.groupCenterStep() with a groupField): what
// patworks.js needs of a fitted one. It loads this file with the first fit.
// The arithmetic of LSS and GroupCenter is the engine's, in the extras module.
// No DOM.

export function functions({ Dataset, PatworksError, adaptationCall, adaptationFail, advised, applySteps, centredGroups, columnNumbers, columnSamples, findColumn, fitPreprocessing, metadataColumns, metadataOutput, nuisanceValues, numbersOf, resolveMetadataFunction, sameAxis, sampleCodes, someOf, xengine }) {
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
    const own = xExternal ? "" : `The designed set is the rows the step was fitted on: in a cross-validation hold out whole samples (withGroups("${sampleIDField}") and { method: "groups" }), or give a designed set as xExternal.`;
    let model;
    try {
      model = adaptationCall(
        () => xengine().LssModel.fit(design.X, design.rows, cols, design.samples, Float64Array.from(design.temperature), step.numComponents, step.polynomialOrder, step.referenceTemperature ?? NaN, extrapolation, step.levelTolerance),
        "FIT_FAILED",
      );
    } catch (error) {
      if (!own || !/:(IncompleteDesign|TooFewLevels)$/.test(error.details?.id)) throw error;
      throw advised(error, own);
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
          if (extrapolation === "error") throw Object.assign(adaptationFail(id, `${text} Set extrapolation: "warn" or "allow" to extrapolate.${own && ` ${own}`}`), { details: { id, ids: outside } });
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

  // -------------------------------------------- a function of one's own

  /** Columns as quoted names: `"path"`, `"path" and "blank"`. */
  const quoted = (names) => names.map((name) => `"${name}"`).join(" and ");
  /** The function did not give what a step must; `ids` are the rows it is about, where it is about some. */
  const wrongOutput = (message, ids) => {
    const error = adaptationFail("patworks:adaptation:OutputContract", message);
    return ids ? Object.assign(error, { details: { ...error.details, ids } }) : error;
  };

  function fitMetadataFunction({ func, metadataFields, preserveFeatures }, input) {
    const columns = metadataColumns(metadataFields);
    const config = resolveMetadataFunction(func, Object.keys(columns));
    const helper = config.style === "builtin";
    const said = helper ? config.name : `The function ${func.name || "(without a name)"} of metadataFunctionStep()`;

    /** What the columns say of the rows of `data`, and the columns they do not have. */
    function valuesOf(data) {
      const values = {};
      const missing = [];
      for (const [name, column] of Object.entries(columns)) {
        if (helper) {
          const numbers = columnNumbers(data, column, `metadataFunctionStep() with ${said} needs the ${name} of every spectrum.`, ["patworks:adaptation:MissingMetadata", "patworks:adaptation:InvalidMetadataValue"]);
          const zero = said === "divideByReference" ? data.ids.filter((_, i) => numbers[i] === 0) : [];
          if (zero.length) {
            const id = "patworks:adaptation:ZeroReference";
            throw Object.assign(adaptationFail(id, `metadataFunctionStep() with ${said}: the column "${column}" is 0 for ${someOf(zero)}, and a spectrum cannot be divided by that.`), { details: { id, ids: zero } });
          }
          values[name] = Array.from(numbers, (v) => [v]);
          continue;
        }
        try {
          const found = findColumn(data, column);
          values[name] = Array.from((numbersOf(data, column) ?? found).values); // (numbers stay numbers when withGroups() has made them the groups)
        } catch (error) {
          if (error.code !== "NO_COLUMN") throw error;
          // (Of a column that is there twice the function would think that it is not there.)
          if (error.details.several) throw adaptationFail("patworks:adaptation:MissingMetadata", `${said} asks for the column "${column}" of every row. ${error.details.several}`);
          missing.push(column);
        }
      }
      return { values, without: missing.length ? ` It was not given ${quoted(missing)}: these data have no such column.` : "" };
    }

    let width = null; // of what it gave in the fit
    function apply(X, rows, data) {
      const { values, without } = valuesOf(data);
      // The spectra and the values it asked for, and nothing else that is known of the rows.
      const alone = new Dataset({ ...data, X: Float64Array.from(X), y: new Float64Array(rows).fill(NaN), groups: null, classes: null, samples: null });
      let result;
      try {
        result = config.style === "one" ? config.call(alone) : config.call(alone, helper ? values[config.key] : values);
      } catch (error) {
        if (helper) throw error;
        throw new PatworksError("FUNCTION_FAILED", `${said} stopped: ${String(error?.message ?? error).replace(/\.$/, "")}.${without}`);
      }
      if (typeof result?.then === "function") throw wrongOutput(`${said} gave a promise. It must give the spectra themselves: write it without async.`);
      const out = metadataOutput(result);
      if (!out?.rows || !out.cols) throw wrongOutput(`${said} must return spectra: the dataset it got with other values, { X, rows, cols } or a list of rows.${without}`);
      if (out.rows !== rows) throw wrongOutput(`${said} gave ${out.rows} rows for ${rows} spectra; it must give one for each.${without}`);
      if (preserveFeatures && out.cols !== data.cols) throw wrongOutput(`${said} gave ${out.cols} values for spectra of ${data.cols}. With preserveFeatures: false the next step gets them as computed features.${without}`);
      if (width !== null && out.cols !== width) throw wrongOutput(`${said} gave ${out.cols} values per spectrum, and ${width} in the fit.${without}`);
      const Y = Float64Array.from(out.X);
      const bad = data.ids.filter((_, i) => !Y.subarray(i * out.cols, (i + 1) * out.cols).every(Number.isFinite));
      if (bad.length) throw wrongOutput(`${said} gave a value that is no finite number for ${someOf(bad)}.${without}`, bad);
      width = out.cols;
      return Y;
    }

    const transformed = apply(input.X, input.rows, input.dataset); // once in a fit, as PATworks' fitTransform
    return {
      transformed,
      ...(preserveFeatures ? {} : { names: Array.from({ length: width }, (_, k) => `f${k + 1}`) }),
      details: { func: helper ? said : func.name || "anonymous", metadataFields: columns, numFeaturesIn: input.cols, numFeaturesOut: width },
      transform: apply,
    };
  }

  // -------------------------------- group centres, by a column of its own

  /** `data` with the column `groupField` as its groups. */
  function groupedBy(data, groupField) {
    try {
      return data.withGroups(groupField);
    } catch (error) {
      const id = { NO_COLUMN: "patworks:preprocessing:MissingGroupLabels", MISSING_LABEL: "patworks:classification:InvalidLabels" }[error.code];
      throw id ? new PatworksError("INVALID_STEP", `groupCenterStep() needs the ${groupField} of every row. ${error.message} (${id})`, { ...error.details, id }) : error;
    }
  }

  /** The engine's step, for which the column is the groups of the rows: at fit, and where new rows are centred by their own group. */
  function fitGroupCenter({ groupField, ...step }, { dataset }) {
    const engines = [step];
    const { X, handle } = fitPreprocessing(engines, groupedBy(dataset, groupField), "none");
    const [learned] = JSON.parse(handle.prepSteps);
    return {
      transformed: X,
      details: { groupField, ...centredGroups(learned, handle.prepGroupNames) },
      transform: (_, __, data) => applySteps(handle, engines, step.mode === "within" ? groupedBy(data, groupField) : data),
      free: () => handle.free(),
    };
  }

  return {
    steps: {
      GroupCenter: { fit: fitGroupCenter, notExported: 'reads a column about the samples, which the exported program does not take. A pipeline with groupCenterStep({ mode: "centroid" }) can be exported, whose groups are the dataset\'s (withGroups()); else centre the spectra with fitSteps() first, and export a pipeline that is fitted on what it gives.' },
      MetadataFunctionTransformer: { fit: fitMetadataFunction, notExported: "reads columns about the samples, which the exported program does not take. Apply it with fitSteps() first, and export a pipeline that is fitted on what it gives." },
      LoadingSpaceStandardization: { fit: fitLss, notExported: "reads the temperature of every spectrum, which the exported program does not take. Correct the spectra with fitSteps() first, and export a pipeline that is fitted on the corrected ones." },
    },
  };
}

// The imputer of gaps from a PCA (pw.pcaImputerStep()): what patworks.js needs
// of a fitted one. It loads this file with the first fit; the engine
// (pca_imputer.rs, in the module of the later families) has the arithmetic. No
// DOM.

export function functions({ engine, illConditioned, missingError }) {
  const NAME = "patworks.preprocessing.PCAImputer";

  /** A fitted imputer as families.js holds a step, and `imputation`, what patworks.js reports of one (emStages). */
  function fitImputer({ numComponents, maxIterations, tolerance }, { X, rows, cols, axis, dataset }) {
    const named = (error, data) => missingError(error, "PCAImputer", data, axis && Number.isFinite(axis[0]) ? axis : null);
    let model;
    try {
      model = engine().PcaImputerModel.fit(X, rows, cols, numComponents, maxIterations, tolerance);
    } catch (error) {
      throw named(error, dataset);
    }
    const { mean, explainedVarianceRatio, imputedValues, missingEntries, ...report } = JSON.parse(model.details());
    const notConverged = (...where) => model.notConverged(...where);
    const fitted = {
      transformed: model.takeFilled(),
      rowWarnings: [],
      transform(X, rows, dataset) {
        try {
          const filled = model.transform(X, rows);
          fitted.rowWarnings = illConditioned(Array.from(model.illConditioned), { components: numComponents }, dataset);
          return filled;
        } catch (error) {
          throw named(error, dataset);
        }
      },
      details: {
        ...report,
        missingEntries: missingEntries.map(([row, column]) => ({ id: dataset.ids[row], row, column, axis: axis[column] })),
        imputedValues: Float64Array.from(imputedValues),
        mean: Float64Array.from(mean),
        explainedVarianceRatio: Float64Array.from(explainedVarianceRatio),
      },
      imputation: { ...report, model: NAME, numComponents, maxIterations, tolerance, notConverged },
      warnings: [notConverged("", "")].filter(Boolean),
      free: () => model.free(),
    };
    return fitted;
  }

  return { steps: { PCAImputer: { fit: fitImputer, notExported: "fills gaps by trimmed score regression, which the exported program does not have. Fit and validate a pipeline that starts with fittedImputerStep() of strategy \"mean\", \"median\" or \"constant\" instead." } } };
}

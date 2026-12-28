// The predictor envelope (pw.predictorEnvelope()): what a fitted one can do
// beside predicting. patworks.js loads this file with the first fit; the engine
// (predictor_envelope.rs, in the module of the later families) has the
// arithmetic. No DOM.
//
// docs/ADDING_A_FAMILY.md takes this file as its example.

export function functions({ FittedRegressor, engine, engineCall, onlyOptions, regressorRows }) {
  class FittedEnvelope extends FittedRegressor {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { dimension, maxIterations } = steps[steps.length - 1];
      const { trainingRank, converged } = this.details;
      if (trainingRank >= dataset.rows - 1 && dimension < trainingRank) this.warnings.push(`The ${trainingRank} directions of the cosine curves are as many as ${dataset.rows} samples allow, so the model fits any response exactly and the dimension chooses nothing. Choose a numBasis well below the number of samples.`);
      else if (dimension === trainingRank) this.warnings.push(`dimension ${dimension} is all that these spectra have (their rank is ${trainingRank}): the model is ordinary least squares, and the envelope leaves nothing out.`);
      else if (!converged) this.warnings.push(`The search for the envelope still improved after ${maxIterations} steps; the last one is kept. A larger maxIterations lets it go on.`);
    }

    /** The scores of `dataset` on the envelope: { ids, scores (rows x columns, row-major), columns, names }. */
    async transform(dataset, options = {}) {
      onlyOptions("transform()", options, []);
      const X = regressorRows(this, dataset);
      const columns = this.details.basis[0].length;
      const scores = Float64Array.from(dataset.rows ? engineCall("PREDICT_FAILED", () => this.model.transform(X, dataset.rows)) : []);
      return { ids: dataset.ids.slice(), scores, columns, names: Array.from({ length: columns }, (_, k) => `envelope${k}`) };
    }
  }

  return {
    codes: { "patworks:regression:Rank": "COMPONENTS_UNAVAILABLE", "patworks:regression:Response": "SHAPE_MISMATCH" },
    models: {
      PredictorEnvelope: {
        fit: ({ dimension, numBasis, maxIterations }, { X, y, rows, cols }) => engine().EnvelopeModel.fit(X, y, rows, cols, dimension, numBasis, maxIterations),
        Fitted: FittedEnvelope,
      },
    },
  };
}

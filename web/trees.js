// Random forests (pw.randomForestRegressor(), pw.randomForestClassifier()):
// what a fitted one can do beside predicting. patworks.js loads this file with
// the first fit; the engine (crates/patworks-core/src/trees, in the module of
// the later families) has the arithmetic. No DOM.

/** A list of the engine's JSON, where null is NaN. */
const listed = (values) => values && Float64Array.from(values, (v) => v ?? NaN);
/** The lists of an object as arrays of `Type`. */
const typed = (Type, lists) => Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, Type.from(list)]));

/** What a fitted forest has beside its predictions: `Fitted` is the fitted model of a response or of classes. */
function withTrees(Fitted, PatworksError) {
  class FittedForest extends Fitted {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { oobError, oobR2, oobPredictions, oobProbabilities, oobClassIndex, impurityImportance, oobPermutationImportance, ...counts } = this.details;
      const { bootstrap, permutationImportance, numTrees } = steps[steps.length - 1];
      this.details = Object.freeze({
        ...counts,
        oobError: oobError ?? NaN,
        ...(oobPredictions ? { oobR2: oobR2 ?? NaN, oobPredictions: listed(oobPredictions) } : { oobLabels: oobClassIndex.map((k) => (k === null ? null : this.classes[k])), oobProbabilities: listed(oobProbabilities) }),
        impurityImportance: listed(impurityImportance),
        oobPermutationImportance: listed(oobPermutationImportance),
      });
      const never = dataset.rows - counts.numOutOfBag;
      if (!bootstrap) this.warnings.push(`With bootstrap: false every tree learns from every sample: there are no out-of-bag results${permutationImportance ? ", and no permutation importance, which needs them" : ""}. crossValidate() says how well this forest predicts.`);
      else if (never) this.warnings.push(`${never} of ${dataset.rows} samples ${never === 1 ? "was" : "were"} drawn by all ${numTrees} trees and ${never === 1 ? "has" : "have"} no out-of-bag prediction; the out-of-bag error is that of the others. With more trees (numTrees) every sample has one.`);
    }

    #model() {
      if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
      return this.model;
    }

    /**
     * PATworks' Trees: for each tree a value per node, the root first. A
     * sample goes to node `left` when its value of `variable` (a place among
     * the columns that the model sees, from 0; -1 in a leaf) is at most
     * `threshold`, else to node `right`. `value`: the mean response of the
     * samples in the node, or the share of every class, node after node;
     * `numSamples`; `gain`: by how much the split lowers the impurity;
     * `depth`: 0 for the root.
     */
    trees() {
      const model = this.#model();
      return Array.from({ length: model.total }, (_, k) => {
        const { threshold, value, gain, ...places } = JSON.parse(model.tree(k));
        return { ...typed(Int32Array, places), ...typed(Float64Array, { threshold, value, gain }) };
      });
    }

    /** PATworks' InBag: for each tree how often it drew each sample, in the order of `trainIds`. 0: it left the sample out. */
    inBag() {
      const [drawn, rows] = [this.#model().inBag(), this.trainIds.length];
      return Array.from({ length: this.model.total }, (_, k) => drawn.slice(k * rows, (k + 1) * rows));
    }

    /** PATworks' BinEdges: for each column that the model sees the thresholds that a split can have, ascending. */
    binEdges() {
      const [edges, cols] = [this.#model().binEdges(), this.details.impurityImportance.length];
      const each = edges.length / cols;
      return Array.from({ length: cols }, (_, j) => edges.slice(j * each, (j + 1) * each).filter(Number.isFinite));
    }
  }
  return FittedForest;
}

export function functions({ Dataset, FittedRegressor, PatworksError, engine, engineCall, families, regressorRows, scoreResponse }) {
  /** The engine's model of a step, all its trees grown at once unless `watched`: then patworks.js grows them bit by bit. */
  function planted(Model, step, { X, y, labels, rows, cols }, watched) {
    const model = Model.plant(X, labels ?? y, rows, cols, JSON.stringify(step));
    if (!watched) model.grow(step.numTrees);
    return model;
  }

  class FittedForestRegressor extends withTrees(FittedRegressor, PatworksError) {
    /**
     * PATworks' diagnostics(X, Y): the predictions of `dataset`; `treeStd`, the
     * standard deviation of what the trees say of each sample (how much they
     * disagree, no error of prediction); residuals (reference - prediction),
     * their squares and the metrics (as evaluate(); null where a reference is
     * missing).
     */
    async diagnostics(dataset) {
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "diagnostics() of a random forest needs the samples to look at: diagnostics(dataset).");
      const reference = Float64Array.from(dataset.y); // before the await
      const X = regressorRows(this, dataset);
      const treeStd = Float64Array.from(dataset.rows ? engineCall("PREDICT_FAILED", () => this.model.treeStd(X, dataset.rows)) : []);
      const { ids, values: predictions } = await this.predict(dataset);
      const residuals = reference.map((v, i) => v - predictions[i]);
      return {
        ids,
        predictions,
        treeStd,
        residuals,
        squaredResiduals: residuals.map((e) => e * e),
        metrics: ids.length && reference.every(Number.isFinite) ? scoreResponse(reference, predictions) : null,
      };
    }
  }

  return {
    codes: { "patworks:regression:TooFewSamples": "TOO_FEW_ROWS" },
    models: {
      RandomForestClassifier: { fit: (step, input, watched) => planted(engine().ForestClassifier, step, input, watched), grows: "trees", Fitted: withTrees(families.FittedLaterClassifier, PatworksError) },
      RandomForestRegressor: { fit: (step, input, watched) => planted(engine().ForestRegressor, step, input, watched), grows: "trees", Fitted: FittedForestRegressor },
    },
  };
}

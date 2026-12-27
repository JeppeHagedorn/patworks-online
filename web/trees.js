// Random forests (pw.randomForestRegressor(), pw.randomForestClassifier()) and
// gradient boosting (pw.gradientBoostingRegressor(),
// pw.gradientBoostingClassifier()): what a fitted one can do beside predicting.
// patworks.js loads this file with the first fit; the engine
// (crates/patworks-core/src/trees, in the module of the later families) has the
// arithmetic. No DOM.

/** A list of the engine's JSON, where null is NaN. */
const listed = (values) => values && Float64Array.from(values, (v) => v ?? NaN);
/** The lists of an object as arrays of `Type`; null, which stands for a number that is not finite, is NaN and not 0. */
const typed = (Type, lists) => Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, Type.from(list, (v) => v ?? NaN)]));

/** What a fitted model of trees has beside its predictions: `Fitted` is that of a response or of classes. */
function withTrees(Fitted, PatworksError) {
  return class FittedTrees extends Fitted {
    /** The engine's model, while there is one. */
    grownModel() {
      if (!this.model) throw new PatworksError("STALE_HANDLE", "This fitted pipeline was disposed.");
      return this.model;
    }

    /** `count` of its trees from tree `first` on, each as lists. */
    treesFrom(first, count) {
      const model = this.grownModel();
      return Array.from({ length: count }, (_, k) => {
        const { threshold, value, gain, ...places } = JSON.parse(model.tree(first + k));
        return { ...typed(Int32Array, places), ...typed(Float64Array, { threshold, value, gain }) };
      });
    }

    /** PATworks' BinEdges: for each column that the model sees the thresholds that a split can have, ascending. */
    binEdges() {
      const [edges, cols] = [this.grownModel().binEdges(), this.details.impurityImportance.length];
      const each = edges.length / cols;
      return Array.from({ length: cols }, (_, j) => edges.slice(j * each, (j + 1) * each).filter(Number.isFinite));
    }
  };
}

/** What a fitted forest has. */
function asForest(FittedTrees) {
  return class FittedForest extends FittedTrees {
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
      const every = numTrees === 1 ? "the one tree" : `all ${numTrees} trees`;
      if (!bootstrap) this.warnings.push(`With bootstrap: false every tree learns from every sample: there are no out-of-bag results${permutationImportance ? ", and no permutation importance, which needs them" : ""}. crossValidate() says how well this forest predicts.`);
      else if (dataset.rows === 1) this.warnings.push("The only sample is drawn by every tree: there are no out-of-bag results, whatever numTrees is. A forest needs more samples.");
      else if (never === dataset.rows) this.warnings.push(`Every sample was drawn by ${every}: there are no out-of-bag results. With more trees (numTrees) every sample has one.`);
      else if (never) this.warnings.push(`${never} of ${dataset.rows} samples ${never === 1 ? "was" : "were"} drawn by ${every} and ${never === 1 ? "has" : "have"} no out-of-bag prediction; the out-of-bag error is that of the others. With more trees (numTrees) every sample has one.`);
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
      return this.treesFrom(0, this.grownModel().total);
    }

    /** PATworks' InBag: for each tree how often it drew each sample, in the order of `trainIds`. 0: it left the sample out. */
    inBag() {
      const [drawn, rows] = [this.grownModel().inBag(), this.trainIds.length];
      return Array.from({ length: this.model.total }, (_, k) => drawn.slice(k * rows, (k + 1) * rows));
    }
  };
}

/** What a fitted boosted model has. */
function asBoosted(FittedTrees) {
  return class FittedBoosting extends FittedTrees {
    constructor(steps, model, dataset, prepared) {
      super(steps, model, dataset, prepared);
      const { trainLoss, validationLoss, validationRows, impurityImportance, initialScores, ...others } = this.details;
      this.details = Object.freeze({
        ...(initialScores && { initialScores: listed(initialScores) }),
        ...others,
        ...typed(Float64Array, { trainLoss, validationLoss, impurityImportance }),
        validationRows: Uint8Array.from(validationRows),
      });
    }

    /** What the engine's predictStages() gives for the prepared rows `X`: a list for each stage. */
    stagesOf(X, rows) {
      const { numTreesFitted } = this.details;
      const all = rows ? this.grownModel().predictStages(X, rows) : new Float64Array(0);
      const each = all.length / numTreesFitted;
      return Array.from({ length: numTreesFitted }, (_, k) => all.slice(k * each, (k + 1) * each));
    }
  };
}

export function functions({ Dataset, FittedRegressor, PatworksError, engine, engineCall, families, preparedRows, regressorRows, scoreResponse }) {
  /** The engine's model of a step, all its trees grown at once unless `watched`: then patworks.js grows them bit by bit. */
  function planted(Model, step, { X, y, labels, rows, cols }, watched) {
    const model = Model.plant(X, labels ?? y, rows, cols, JSON.stringify(step));
    if (!watched) model.grow(step.numTrees);
    return model;
  }

  /**
   * PATworks' diagnostics(X, Y) of a regression model: the predictions of
   * `dataset`, what `more(X, rows)` gives, residuals (reference - prediction),
   * their squares and the metrics (as evaluate(); null where a reference is
   * missing).
   */
  async function diagnosed(fitted, dataset, what, more) {
    if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", `diagnostics() of ${what} needs the samples to look at: diagnostics(dataset).`);
    const reference = Float64Array.from(dataset.y); // before the await
    const own = more?.(regressorRows(fitted, dataset), dataset.rows);
    const { ids, values: predictions } = await fitted.predict(dataset);
    const residuals = reference.map((v, i) => v - predictions[i]);
    return {
      ids,
      predictions,
      ...own,
      residuals,
      squaredResiduals: residuals.map((e) => e * e),
      metrics: ids.length && reference.every(Number.isFinite) ? scoreResponse(reference, predictions) : null,
    };
  }

  class FittedForestRegressor extends asForest(withTrees(FittedRegressor, PatworksError)) {
    /** diagnosed(), with `treeStd`: the standard deviation of what the trees say of each sample (how much they disagree, no error of prediction). */
    async diagnostics(dataset) {
      return diagnosed(this, dataset, "a random forest", (X, rows) => ({ treeStd: Float64Array.from(rows ? engineCall("PREDICT_FAILED", () => this.model.treeStd(X, rows)) : []) }));
    }
  }

  class FittedBoostingRegressor extends asBoosted(withTrees(FittedRegressor, PatworksError)) {
    /** PATworks' Trees: the tree of each stage kept, as those of a forest; `value` is what it adds, multiplied by the learning rate. */
    trees() {
      return this.treesFrom(0, this.details.numTreesFitted);
    }

    /** PATworks' predictStages(X): `values[k]` holds the predictions of `dataset` after k + 1 trees. */
    async predictStages(dataset) {
      this.grownModel();
      if (!(dataset instanceof Dataset)) throw new PatworksError("INVALID_OPTION", "predictStages() needs the samples to predict, as a dataset: predictStages(dataset).");
      const X = regressorRows(this, dataset);
      return { ids: dataset.ids.slice(), values: engineCall("PREDICT_FAILED", () => this.stagesOf(X, dataset.rows)), responseName: this.responseName, responseUnit: this.responseUnit };
    }

    async diagnostics(dataset) {
      return diagnosed(this, dataset, "gradient boosting");
    }
  }

  /** predict() gives `probabilities` and `decision`, the scores of the classes that they are the softmax of (PATworks' decisionFunction). */
  class FittedBoostingClassifier extends asBoosted(withTrees(families.FittedLaterClassifier, PatworksError)) {
    /** PATworks' Trees: for each stage kept a list of its trees, one for each class; of two classes one, whose values are the log-odds of the second. */
    trees() {
      const each = this.classes.length === 2 ? 1 : this.classes.length;
      return Array.from({ length: this.details.numTreesFitted }, (_, stage) => this.treesFrom(stage * each, each));
    }

    /** PATworks' predictStages(X): `probabilities[k]` holds those of `dataset` after k + 1 stages, samples x classes, row-major. */
    async predictStages(dataset) {
      const X = preparedRows(this, dataset);
      return { ids: dataset.ids.slice(), classes: this.classes.slice(), probabilities: engineCall("PREDICT_FAILED", () => this.stagesOf(X, dataset.rows)) };
    }
  }

  return {
    codes: {
      "patworks:classification:TooFewClasses": "TOO_FEW_CLASSES",
      "patworks:classification:ValidationFraction": "INVALID_OPTION",
      "patworks:regression:TooFewSamples": "TOO_FEW_ROWS",
      "patworks:regression:ValidationFraction": "INVALID_OPTION",
    },
    models: {
      GradientBoostingClassifier: { fit: (step, input, watched) => planted(engine().BoostingClassifier, step, input, watched), grows: "trees", Fitted: FittedBoostingClassifier },
      GradientBoostingRegressor: { fit: (step, input, watched) => planted(engine().BoostingRegressor, step, input, watched), grows: "trees", Fitted: FittedBoostingRegressor },
      RandomForestClassifier: { fit: (step, input, watched) => planted(engine().ForestClassifier, step, input, watched), grows: "trees", Fitted: asForest(withTrees(families.FittedLaterClassifier, PatworksError)) },
      RandomForestRegressor: { fit: (step, input, watched) => planted(engine().ForestRegressor, step, input, watched), grows: "trees", Fitted: FittedForestRegressor },
    },
  };
}

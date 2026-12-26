// Several responses predicted together (a dataset with Y and responseNames):
// what predictions of them are, and how pw.evaluate() scores them. patworks.js
// loads this file when it first meets several. No DOM.
//
// One response never comes here: it keeps the code it had in patworks.js. The
// refusals of what takes one response are in contract.js.

/** The functions, made with what they take from patworks.js, which is the caller. */
export function functions({ PatworksError, Predictions, evaluate, oneBeside, responsePositions }) {
  /** What predictions of several responses can do. (It inherits from Predictions, so that a copy of an argument keeps it.) */
  const severalPredictions = Object.create(Predictions.prototype, {
    response: {
      /** The predictions of one response (its name, or its place from 0), as a model of that one gives them: { ids, values, responseName, responseUnit }. */
      value(which) {
        const [j] = responsePositions(this, which);
        const { ids, values, cols, responseNames, responseUnits, warnings, failed } = this;
        const one = new Predictions(ids.slice(), values.filter((_, k) => k % cols === j), responseNames[j], responseUnits[j], warnings);
        return failed ? Object.freeze(Object.assign(Object.create(Predictions.prototype), one, { failed })) : one;
      },
    },
  });

  /** Predictions of the responses of `source` (a dataset, a model): `values` holds a row for each of `ids`, `cols` responses wide. */
  const predictionsOf = (ids, values, { responseNames, responseUnits }, warnings = []) =>
    Object.freeze(Object.assign(Object.create(severalPredictions), { ids, values, rows: ids.length, cols: responseNames.length, responseNames, responseUnits, ...(warnings.length ? { warnings } : {}) }));

  /** The metrics of patworks.metrics.evaluate, which are averaged over the responses. */
  const AVERAGED = ["rmse", "mse", "mae", "r2", "rpd", "rpdsep", "sep", "syx", "slope"];

  /** pw.evaluate() where the dataset or the predictions have several responses: each by itself, and the plain mean of each metric. */
  async function evaluateSeveral(dataset, predictions, options) {
    const { ids, values, responseNames: names = [] } = predictions;
    const { Y, responseNames, responseUnits, groups } = dataset;
    if (!(responseNames?.length > 1)) throw oneBeside("predictions", names, "data");
    if (values.length !== ids.length * (names.length || 1)) throw new PatworksError("SHAPE_MISMATCH", `The predictions have ${values.length} values for ${ids.length} ids${names.length > 1 ? ` of ${names.length} responses` : ""}. Those of several responses have their responseNames, and values row by row.`);
    if (names.length < 2) throw oneBeside("data", responseNames, "predictions");
    // (evaluate() reads all it is given before it returns: nothing here is read after a wait.)
    const perResponse = await Promise.all(
      responsePositions(dataset, names).map((at, j) => {
        const column = (matrix, q, k) => matrix.filter((_, i) => i % q === k);
        const one = { ids: dataset.ids, groups, y: column(Y, responseNames.length, at), responseUnit: responseUnits[at] };
        return evaluate(one, { ids, values: column(values, names.length, j) }, options).then((scored) => ({ response: responseNames[at], ...scored }));
      }),
    );
    const mean = (key) => perResponse.reduce((sum, scored) => sum + scored[key], 0) / names.length;
    return { n: ids.length, responseNames: perResponse.map(({ response }) => response), ...Object.fromEntries(AVERAGED.map((key) => [key, mean(key)])), perResponse };
  }

  return { evaluate: evaluateSeveral, predictionsOf };
}

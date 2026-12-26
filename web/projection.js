// Rotated loadings (pw.orthomax()). patworks.js loads this file with the first
// call; the engine (rotation.rs, in the module of the later families) has the
// arithmetic. No DOM.

export function functions({
  PatworksError, engine, matrixInput, regressorError, rotationRules, wave7Options,
}) {
  const codes = {
    "patworks:decomposition:OrthomaxRange": "FIT_FAILED",
  };
  /** What `run` gives; an engine error gets the code of its id above, or else `code`. */
  const call = (code, dataset, run) => {
    try {
      return run();
    } catch (error) {
      const id = /\((patworks:[\w:]+)\)$/.exec(error?.message)?.[1];
      throw codes[id] ? new PatworksError(codes[id], error.message, { id }) : regressorError(error, code, dataset);
    }
  };
  const numbers = (list) => Float64Array.from(list);

  // ------------------------------------------------------------ rotations

  /** The options of a rotation, checked as those of a step are. */
  function rotationOptions(name, given) {
    const o = wave7Options(name, given, Object.fromEntries(Object.entries(rotationRules).map(([key, [value]]) => [key, value])));
    for (const [key, [, rule]] of Object.entries(rotationRules)) o[key] = rule(name, key, o[key]) ?? o[key];
    return o;
  }

  /** The numbers of the rotation `found` with these options, which is freed. */
  function readRotation(found, { method, normalize }) {
    try {
      const { gamma, ...said } = JSON.parse(found.details());
      const rotation = numbers(found.matrix());
      return {
        rotated: numbers(found.rotated()),
        rotation,
        columns: Math.sqrt(rotation.length),
        history: numbers(found.history()),
        information: { method, gamma, normalize, ...said, normalizedHistory: numbers(found.normalizedHistory()) },
      };
    } finally {
      found.free();
    }
  }

  /** The rotation of variables x components loadings. */
  const turn = (loadings, rows, columns, o) => readRotation(call("FIT_FAILED", null, () => engine().Rotation.of(loadings, rows, columns, o.method, o.gamma ?? NaN, o.normalize, o.tolerance, o.maxIterations)), o);

  return {
    codes,

    async orthomax(given, options = {}) {
      const o = rotationOptions("orthomax()", options);
      const { X, rows, cols } = matrixInput(given, "The loadings of orthomax()");
      return turn(X, rows, cols, o);
    },
  };
}

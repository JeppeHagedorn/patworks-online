// A family of methods for tools/check_families.mjs alone (it is not part of
// web/): four small ones in JavaScript whose results the built-in steps give
// too, or that a few lines compute, to try the ways a family is hooked in.

export function functions({ PatworksError, engine, families, onlyOptions, stable }) {
  if (typeof engine().sourceId !== "function") throw new Error("the engine's third module is not there");
  const meansOf = (X, rows, cols) => {
    const mean = new Float64Array(cols);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) mean[j] += X[i * cols + j];
    return mean.map((sum) => sum / rows);
  };
  const eachRow = (X, rows, width, row) => {
    const cols = X.length / rows;
    const out = new Float64Array(rows * width);
    for (let i = 0; i < rows; i++) row(X.subarray(i * cols, (i + 1) * cols), out.subarray(i * width, (i + 1) * width));
    return out;
  };

  class NearestMean {
    constructor(step, { X, rows, cols, dataset }, codes, names) {
      this.classes = JSON.stringify(names);
      this.means = names.map((_, k) => {
        const own = codes.flatMap((code, i) => (code === k ? [i] : []));
        return meansOf(Float64Array.from(own.flatMap((i) => Array.from(X.subarray(i * cols, (i + 1) * cols)))), own.length, cols);
      });
      this.farthest = step.farthest;
      this.rows = dataset.rows;
      NearestMean.alive++;
    }
    details() {
      return JSON.stringify({ rows: this.rows });
    }
    classify(X, rows) {
      const distances = eachRow(X, rows, this.means.length, (x, out) => this.means.forEach((m, k) => (out[k] = Math.hypot(...x.map((v, j) => v - m[j])))));
      const labels = Array.from({ length: rows }, (_, i) => {
        const own = Array.from(distances.subarray(i * this.means.length, (i + 1) * this.means.length));
        const k = own.indexOf(Math.min(...own));
        return own[k] <= this.farthest ? k : -1;
      });
      return JSON.stringify({ labels, distances: Array.from(distances) });
    }
    free() {
      NearestMean.alive--;
    }
  }
  NearestMean.alive = 0;

  return {
    codes: { "patworks:trial:TooFew": "SHAPE_MISMATCH" },
    alive: () => NearestMean.alive,
    /** The mean of every column: a function that is no model and no step. It reads its data after a wait, so it holds a copy. */
    async trialMeans(dataset, options = {}) {
      onlyOptions("trialMeans()", options, ["shift"]);
      const { shift = 0 } = options;
      if (!Number.isFinite(shift)) throw new PatworksError("INVALID_OPTION", `shift must be a number; got ${shift}.`);
      const d = stable(dataset);
      await null;
      return { means: meansOf(d.X, d.rows, d.cols).map((v) => v + shift) };
    },
    steps: {
      TrialCenter: {
        fit(step, { X, rows, cols }) {
          const mean = meansOf(X, rows, cols);
          return { transform: (X, rows) => eachRow(X, rows, cols, (x, out) => x.forEach((v, j) => (out[j] = v - mean[j]))), details: { mean }, warnings: rows < 12 ? [`the means are of ${rows} rows only`] : [] };
        },
      },
      TrialSubset: {
        fit({ every }, { cols }) {
          const kept = Array.from({ length: Math.ceil(cols / every) }, (_, k) => k * every);
          return { kept, transform: (X, rows) => eachRow(X, rows, kept.length, (x, out) => kept.forEach((j, k) => (out[k] = x[j]))), details: { kept } };
        },
      },
      TrialHalves: {
        fit(step, { cols }) {
          const half = Math.floor(cols / 2);
          const mean = (x) => x.reduce((sum, v) => sum + v, 0) / x.length;
          return { names: ["first", "second"], transform: (X, rows) => eachRow(X, rows, 2, (x, out) => out.set([mean(x.subarray(0, half)), mean(x.subarray(half))])) };
        },
      },
    },
    models: {
      TrialNearestMean: {
        fit(step, input) {
          const labels = input.dataset.classes;
          const names = [...new Set(labels)].sort();
          if (names.length < 2) throw new Error("Two classes at least. (patworks:trial:TooFew)"); // (as the engine says its own)
          return new NearestMean(step, input, labels.map((label) => names.indexOf(label)), names);
        },
        Fitted: families.FittedLaterClassifier,
      },
    },
  };
}

// A family of methods for tools/check_families.mjs alone (it is not part of
// web/): small ones in JavaScript whose results the built-in steps give too, or
// that a few lines compute, to try the ways a family is hooked in: a step for
// each thing one can learn from or give, one that fails with new rows, and a
// classifier.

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
      this.least = step.least;
      this.gives = step.gives;
      this.penalties = step.penalties ?? names.map(() => 1);
      this.rows = dataset.rows;
      NearestMean.alive++;
    }
    details() {
      return JSON.stringify({ rows: this.rows });
    }
    classify(X, rows) {
      if (rows < this.least) throw new Error("Too few rows here. (patworks:trial:TooFew)");
      const distances = eachRow(X, rows, this.means.length, (x, out) => this.means.forEach((m, k) => (out[k] = this.penalties[k] * Math.hypot(...x.map((v, j) => v - m[j])))));
      const labels = Array.from({ length: rows }, (_, i) => {
        const own = Array.from(distances.subarray(i * this.means.length, (i + 1) * this.means.length));
        const k = own.indexOf(Math.min(...own));
        return own[k] <= this.farthest ? k : -1;
      });
      if (this.gives === "gap") labels[rows - 1] = this.means.length; // (a class there is not)
      return JSON.stringify({ labels: this.gives === "short" ? labels.slice(1) : labels, distances: Array.from(distances) });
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
      /** Keeps the `top` columns that correlate best with the reference values. (TrialTopUnsaid is the same, declared without its response.) */
      ...Object.fromEntries(["TrialTop", "TrialTopUnsaid"].map((name) => [name, {
        fit({ top }, { X, y, rows, cols }) {
          const mean = meansOf(X, rows, cols);
          const middle = y.reduce((sum, v) => sum + v, 0) / rows;
          const r = Array.from({ length: cols }, (_, j) => {
            let [xy, xx] = [0, 0];
            for (let i = 0; i < rows; i++) {
              const d = X[i * cols + j] - mean[j];
              xy += d * (y[i] - middle);
              xx += d * d;
            }
            return Math.abs(xy) / Math.sqrt(xx);
          });
          const kept = r.map((_, j) => j).sort((a, b) => r[b] - r[a] || a - b).slice(0, top).sort((a, b) => a - b);
          return { kept, transform: (X, rows) => eachRow(X, rows, kept.length, (x, out) => kept.forEach((j, k) => (out[k] = x[j]))), details: { r } };
        },
      }])),
      /** Lifts every spectrum by how far the sample's own entry in a column about the samples is from the calibration mean; what it saw of the rows is in `seen`. */
      TrialLift: {
        fit({ column }, { dataset }) {
          const seen = [];
          const entries = (d) => {
            seen.push({ rows: d.rows, axis: d.axis[0], x: d.X[0], references: d.y.some((v) => !Number.isNaN(v)), classes: d.classes !== null, groups: d.groups?.slice() ?? null });
            return column === "" ? d.groups.map((name) => Number(name.slice(1))) : Array.from(d.column(column).values);
          };
          const values = entries(dataset);
          const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
          return {
            transform(X, rows, d) {
              const own = entries(d);
              const cols = X.length / rows;
              return X.map((v, k) => v + 0.01 * (own[Math.floor(k / cols)] - mean));
            },
            details: { mean, seen },
          };
        },
      },
      /** Passes the spectra on, and those of rows it was not fitted on in the way `gives` says. */
      TrialFault: {
        fit({ gives }) {
          let fitted = false;
          return {
            transform(X, rows) {
              const now = fitted ? gives : "all";
              fitted = true;
              if (now === "few") throw new Error("Too few rows here. (patworks:trial:TooFew)"); // (as the engine says its own)
              return now === "gap" ? X.map((v, k) => (k === X.length - 1 ? NaN : v)) : now === "short" ? X.slice(1) : X;
            },
          };
        },
      },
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
      /** The mean of the reference values for every row; fewer rows than `least` are refused as the engine would, and `gives` says what is wrong with the predictions. */
      TrialMean: {
        fit: ({ least, gives }, { y }) => ({
          details: () => JSON.stringify({ mean: y.reduce((sum, v) => sum + v, 0) / y.length }),
          predict(X, rows) {
            if (rows < least) throw new Error("Too few rows here. (patworks:trial:TooFew)");
            const values = new Float64Array(rows).fill(y.reduce((sum, v) => sum + v, 0) / y.length);
            return gives === "gap" ? values.fill(NaN, rows - 1) : gives === "short" ? values.slice(1) : values;
          },
          free() {},
        }),
      },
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

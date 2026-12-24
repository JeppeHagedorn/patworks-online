// A plan of what is left out of a dataset by hand: axis ranges, and rows
// with a reason (PATworks' patworks.Curation). patworks.js makes one with
// pw.curation(). No DOM, no engine.
//
// A plan applies no rule and reads no reference value: it holds what it was
// told, in the order it was told, and gives a new plan at every change.

const isList = (value) => Array.isArray(value) || ArrayBuffer.isView(value);

/** The nearest double below `x`. */
function below(x) {
  if (x === 0) return -Number.MIN_VALUE;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigInt64(0, view.getBigInt64(0) + (x > 0 ? -1n : 1n));
  return view.getFloat64(0);
}
const above = (x) => -below(-x);

/** Ranges by their low end; those that overlap or touch as one. */
function merged(ranges) {
  const out = [];
  for (const [low, high] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && low <= last[1]) last[1] = Math.max(last[1], high);
    else out.push([low, high]);
  }
  return out;
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const RESERVED = /^(await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|pw|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield)$/;
const oneLine = (text) => text.replace(/[\r\n\u2028\u2029]+/g, " ");

export class Curation {
  #api;

  /** api: { Dataset, PatworksError } of patworks.js, which is the caller. */
  constructor(api, ranges = [], samples = []) {
    this.#api = api;
    /** What is cut of the axis: [low, high], inclusive, in order and apart. */
    this.excludedRanges = Object.freeze(ranges.map((range) => Object.freeze(range)));
    /** The rows left out: { id, occurrence (1), reason }, in the order they were named. */
    this.excludedSamples = Object.freeze(samples.map((sample) => Object.freeze(sample)));
    Object.freeze(this);
  }

  #fail(code, id, message) {
    throw new this.#api.PatworksError(code, `${message} (patworks:curation:${id})`, { id: `patworks:curation:${id}` });
  }

  #with({ ranges = this.excludedRanges, samples = this.excludedSamples }) {
    return new Curation(this.#api, ranges.map((range) => [...range]), samples.map((sample) => ({ ...sample })));
  }

  #dataset(dataset) {
    if (!(dataset instanceof this.#api.Dataset)) this.#fail("INVALID_OPTION", "Data", "A curation reads one dataset.");
    return dataset;
  }

  #range(low, high) {
    if (![low, high].every(Number.isFinite)) this.#fail("INVALID_OPTION", "InvalidRange", "A range needs two finite axis values.");
    return low <= high ? [low, high] : [high, low];
  }

  #options(options, allowed) {
    if (options === null || typeof options !== "object" || isList(options)) this.#fail("INVALID_OPTION", "Options", `Options must be an object: { ${allowed.join(", ")} }.`);
    for (const key of Object.keys(options)) if (!allowed.includes(key)) this.#fail("INVALID_OPTION", "Options", `"${key}" is not an option here (${allowed.join(", ")}).`);
    return options;
  }

  /** Ids as text; one id or a list, text or numbers. */
  #ids(ids) {
    const list = isList(ids) ? Array.from(ids) : [ids];
    if (!list.every((id) => (typeof id === "string" && id !== "") || (typeof id === "number" && !Number.isNaN(id)))) this.#fail("INVALID_OPTION", "SampleID", "Ids must be text or numbers, one or a list.");
    return list.map(String);
  }

  /** One value for all, or one for each. */
  #each(value, n, id, noun, ok) {
    const list = isList(value) ? Array.from(value) : Array(n).fill(value);
    if (list.length !== n) this.#fail("SHAPE_MISMATCH", id, `Give one ${noun} for all or one for each (${n}).`);
    if (!list.every(ok)) this.#fail("INVALID_OPTION", id, `${noun} must be ${id === "Reason" ? "text" : "a whole number from 1"}.`);
    return list;
  }

  #occurrences = (value, n) => this.#each(value, n, "Occurrence", "occurrence", (k) => Number.isInteger(k) && k >= 1);

  /** Cut the axis values from `low` to `high`, both included (either order). */
  excludeRange(low, high) {
    return this.#with({ ranges: merged([...this.excludedRanges.map((range) => [...range]), this.#range(low, high)]) });
  }

  /** Put the axis values from `low` to `high` back, both included; a cut around them becomes two. */
  includeRange(low, high) {
    const [from, to] = this.#range(low, high);
    const ranges = this.excludedRanges.flatMap(([a, b]) => {
      if (b < from || a > to) return [[a, b]];
      return [...(a < from ? [[a, below(from)]] : []), ...(b > to ? [[above(to), b]] : [])];
    });
    return this.#with({ ranges });
  }

  /** Leave rows out by id. `reason`: one text, or one for each id. An id named again keeps its place and takes the new reason. */
  excludeSamples(ids, options = {}) {
    const { reason = "", occurrence = 1 } = this.#options(options, ["reason", "occurrence"]);
    const list = this.#ids(ids);
    const reasons = this.#each(reason, list.length, "Reason", "reason", (text) => typeof text === "string");
    const occurrences = this.#occurrences(occurrence, list.length);
    const samples = this.excludedSamples.map((sample) => ({ ...sample }));
    const place = new Map(samples.map((sample) => [`${sample.occurrence} ${sample.id}`, sample]));
    list.forEach((id, k) => {
      const key = `${occurrences[k]} ${id}`;
      const known = place.get(key);
      if (known) known.reason = reasons[k];
      else {
        samples.push({ id, occurrence: occurrences[k], reason: reasons[k] });
        place.set(key, samples.at(-1));
      }
    });
    return this.#with({ samples });
  }

  /** Leave out the rows of `dataset` at `rows`: positions (from 0), or true/false for every row. */
  excludeRows(dataset, rows, options = {}) {
    const { ids } = this.#dataset(dataset);
    const { reason = "" } = this.#options(options, ["reason"]);
    let list = isList(rows) ? Array.from(rows) : [rows];
    if (list.length && list.every((row) => typeof row === "boolean")) {
      if (list.length !== ids.length) this.#fail("SHAPE_MISMATCH", "Rows", `true and false for ${count(list.length, "row")}; the dataset has ${ids.length}.`);
      list = list.flatMap((out, i) => (out ? [i] : []));
    }
    if (!list.every((row) => Number.isInteger(row) && row >= 0 && row < ids.length)) this.#fail("UNKNOWN_ROW", "Rows", `Rows must be positions from 0 to ${ids.length - 1}.`);
    return this.excludeSamples(list.map((row) => ids[row]), { reason });
  }

  /** Take rows back that were left out, by id. */
  includeSamples(ids, options = {}) {
    const { occurrence } = this.#options(options, ["occurrence"]);
    const list = this.#ids(ids);
    const occurrences = occurrence === undefined ? null : this.#occurrences(occurrence, list.length);
    const back = new Set();
    const unknown = [];
    list.forEach((id, k) => {
      const found = this.excludedSamples.filter((sample) => sample.id === id && (!occurrences || sample.occurrence === occurrences[k]));
      if (!found.length) unknown.push(id);
      found.forEach((sample) => back.add(sample));
    });
    if (unknown.length) this.#fail("NOT_EXCLUDED", "NotExcluded", `Not left out by this plan: ${unknown.join(", ")}.`);
    return this.#with({ samples: this.excludedSamples.filter((sample) => !back.has(sample)) });
  }

  /** For each axis value, whether it is kept. */
  keepColumns(axis) {
    if (!isList(axis)) this.#fail("INVALID_OPTION", "Axis", "keepColumns needs a list of axis values.");
    return Array.from(axis, (value) => !this.excludedRanges.some(([low, high]) => value >= low && value <= high));
  }

  /** For each row of `dataset`, whether it is kept. */
  keepRows(dataset) {
    const { ids } = this.#dataset(dataset);
    const out = new Set(this.excludedSamples.map(({ id }) => id));
    const known = new Set(ids);
    const unknown = [...out].filter((id) => !known.has(id));
    if (unknown.length) this.#fail("UNKNOWN_ID", "UnknownSampleID", `The dataset has no row ${unknown.map((id) => `"${id}"`).join(", ")}: the plan was made for another.`);
    const again = this.excludedSamples.find(({ occurrence }) => occurrence !== 1);
    if (again) this.#fail("UNKNOWN_SCAN", "UnknownScan", `"${again.id}" is one row, so there is no occurrence ${again.occurrence}: every row of a dataset has its own id.`);
    return ids.map((id) => !out.has(id));
  }

  /** `dataset` without what the plan leaves out. */
  apply(dataset) {
    const rows = this.keepRows(dataset);
    const columns = this.keepColumns(dataset.axis);
    if (!rows.includes(true)) this.#fail("EMPTY", "EmptyResult", "The plan leaves out every row.");
    if (!columns.includes(true)) this.#fail("EMPTY", "EmptyResult", "The plan cuts the whole axis.");
    const kept = rows.includes(false) ? dataset.take(rows.flatMap((keep, i) => (keep ? [i] : []))) : dataset;
    if (!columns.includes(false)) return kept;
    return new this.#api.Dataset({ ...kept, axis: kept.axis.filter((_, j) => columns[j]), X: kept.X.filter((_, k) => columns[k % columns.length]) });
  }

  /**
   * JavaScript that does what apply() does, with the public functions only:
   * it makes `${name}Curated` from the dataset in the variable `name` (`pw`
   * is patworks.js). With `dataset` the plan is checked against it, and one
   * kept stretch of the axis is written as window(low, high).
   */
  generateCode(name = "data", dataset) {
    if (typeof name !== "string" || !/^[A-Za-z_$][\w$]*$/.test(name) || RESERVED.test(name)) this.#fail("INVALID_OPTION", "VariableName", `${JSON.stringify(name)} cannot be the name of the variable that holds the dataset.`);
    if (dataset !== undefined) this.apply(dataset);
    const { excludedSamples: samples, excludedRanges: ranges } = this;
    const again = samples.find(({ occurrence }) => occurrence !== 1);
    if (again) this.#fail("UNKNOWN_SCAN", "UnknownScan", `"${again.id}" is one row, so there is no occurrence ${again.occurrence}: every row of a dataset has its own id.`);
    const result = `${name}Curated`;
    const lines = [`// Curation: ${count(samples.length, "row")} left out, ${count(ranges.length, "axis range")} cut.`];
    let from = name;
    if (samples.length) {
      const notes = samples.map(({ reason }) => (reason ? ` // ${oneLine(reason)}` : ""));
      lines.push(`const ${name}Excluded = new Set([`);
      samples.forEach(({ id }, k) => lines.push(`  ${JSON.stringify(id)},${notes[k]}`));
      lines.push("]);");
      from = `${from}.select(${from}.ids.filter((id) => !${name}Excluded.has(id)))`;
    }
    if (ranges.length) {
      const cut = `cut ${ranges.map(([low, high]) => `${low} to ${high}`).join(", ")}`;
      const kept = dataset && this.keepColumns(dataset.axis);
      const [first, last] = kept ? [kept.indexOf(true), kept.lastIndexOf(true)] : [];
      if (kept && !kept.slice(first, last + 1).includes(false)) from = `${from}.window(${dataset.axis[first]}, ${dataset.axis[last]}); // ${cut}`;
      else {
        if (samples.length) lines.push(`const ${name}Rows = ${from};`);
        const source = samples.length ? `${name}Rows` : name;
        lines.push(`const ${name}Cut = [${ranges.map((range) => `[${range.join(", ")}]`).join(", ")}];`, `const ${name}Keep = (value) => !${name}Cut.some(([low, high]) => value >= low && value <= high);`);
        from = `new pw.Dataset({ ...${source}, axis: ${source}.axis.filter(${name}Keep), X: ${source}.X.filter((_, k) => ${name}Keep(${source}.axis[k % ${source}.cols])) })`;
      }
    }
    lines.push(`const ${result} = ${from}${from.includes("; //") ? "" : ";"}${from === name ? " // nothing left out" : ""}`);
    return lines.join("\n");
  }
}

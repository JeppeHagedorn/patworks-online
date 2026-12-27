// Batches: groups of rows that belong together (a production batch, a run, a
// day), so that a new batch is what the model will meet. Where their labels
// come from (a table, a pattern in the sample ids, runs of rows), folds that
// keep them whole, which of them a split puts on both sides, the error with
// every batch equal, and a line per batch for the split map (batch-card.js)
// and the Batches CSV. No DOM, no engine and no imports: used by
// analysis.js in the page's worker, by the page, and under Node
// (tools/check_batches.mjs).
//
// `labels` is one batch per row, in row order: names, or codes from batchCodes.

/** The scoring units: every batch equal, every row equal, the mean of the batches' errors. */
export const BATCH_UNITS = Object.freeze(["batch", "row", "mean"]);

/** Longest pattern taken, and most `*` and `#` in one. */
export const MAX_PATTERN_LENGTH = 200;
export const MAX_WILDCARDS = 3;

/** Text of an id or a label, as csv.js reads it: trimmed, NFC. */
const clean = (text) => String(text ?? "").trim().normalize("NFC");

/** A short digest of a text (FNV-1a, 32 bits; 8 hexadecimal digits), to keep log keys short. */
export function digest32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * A mark of one spectrum, all its numbers in order: a whole number below 2^53
 * (cyrb53 of the words of its float64 bits). The same numbers give the same
 * mark; -0 counts as 0, a gap (NaN) as a gap. Not a secret: it tells spectra apart.
 */
export function spectrumMark(row) {
  const words = new Uint32Array(Float64Array.from(row, (v) => (v === 0 ? 0 : v === v ? v : NaN)).buffer);
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let k = 0; k < words.length; k++) {
    a = Math.imul(a ^ words[k], 2654435761);
    b = Math.imul(b ^ words[k], 1597334677);
    a ^= a >>> 15; // (the words of round numbers differ in their upper bits alone, which a product never brings down)
    b ^= b >>> 13;
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** { codes, names }: a number per row, 0 for the first batch met, 1 for the next, ... and the batch of each number. */
export function batchCodes(labels) {
  const seen = new Map();
  const codes = Uint32Array.from(labels, (label) => {
    if (!seen.has(label)) seen.set(label, seen.size);
    return seen.get(label);
  });
  return { codes, names: [...seen.keys()] };
}

/**
 * A digest of which rows share a batch, and of the design ("whole": the
 * folds keep batches whole). Of codes, not names: renaming the batches
 * changes nothing.
 */
export const batchDigest = (labels, design = "whole") => digest32(`${Array.from(batchCodes(labels).codes).join(",")}|${design}`);

// ------------------------------------------------------------ where the labels come from

/** One token of a pattern applied to the set of positions reached (1 per position 0..chars.length): the positions after it. */
function advance(from, token, chars) {
  const to = new Uint8Array(chars.length + 1);
  if (token.kind === "text") {
    for (let i = 0; i + token.chars.length <= chars.length; i++) {
      if (from[i] && token.chars.every((c, k) => chars[i + k] === c)) to[i + token.chars.length] = 1;
    }
  } else if (token.kind === "any") {
    for (let i = 0, reached = 0; i <= chars.length; i++) to[i] = reached |= from[i];
  } else {
    // Digits: one or more.
    for (let i = 1; i <= chars.length; i++) if ((from[i - 1] || to[i - 1]) && /^\p{Nd}$/u.test(chars[i - 1])) to[i] = 1;
  }
  return to;
}

const start = (length) => {
  const set = new Uint8Array(length + 1);
  set[0] = 1;
  return set;
};

/** The pattern's tokens before and after {batch}. */
function parsePattern(pattern) {
  const text = clean(pattern);
  if (text.length > MAX_PATTERN_LENGTH) throw new Error(`The pattern has ${text.length} characters; at most ${MAX_PATTERN_LENGTH} are read.`);
  const parts = text.split("{batch}");
  if (parts.length !== 2) throw new Error(`The pattern needs {batch} once, where the batch stands in the sample id, for example {batch}-*. It has it ${parts.length - 1} times.`);
  if (/[{}]/.test(parts.join(""))) throw new Error("Only {batch} is written in braces; for a brace in the ids, write *.");
  if ((parts.join("").match(/[*#]/g) ?? []).length > MAX_WILDCARDS) throw new Error(`At most ${MAX_WILDCARDS} of * and # in one pattern.`);
  return parts.map((part) =>
    (part.match(/\*|#|[^*#]+/g) ?? []).map((piece) => (piece === "*" ? { kind: "any" } : piece === "#" ? { kind: "digits" } : { kind: "text", chars: Array.from(piece) })),
  );
}

/** The batch in one id: its text, null when the pattern does not match, undefined when it matches with different batches. */
function batchIn(id, before, after) {
  const chars = Array.from(id);
  const length = chars.length;
  const starts = before.reduce((set, token) => advance(set, token, chars), start(length));
  // From the end: the rest of the pattern read backwards.
  const reversed = chars.slice().reverse();
  const ends = after
    .slice()
    .reverse()
    .reduce((set, token) => advance(set, token.chars ? { ...token, chars: token.chars.slice().reverse() } : token, reversed), start(length))
    .reverse();
  // next[i]: the nearest end after i with only batch characters between (0: none).
  const next = new Uint32Array(length + 1);
  for (let i = length - 1; i >= 0; i--) if (/^[\p{L}\p{M}\p{N}.]$/u.test(chars[i])) next[i] = ends[i + 1] ? i + 1 : next[i + 1];
  let found = null;
  for (let i = 0; i < length; i++) {
    if (!starts[i] || !next[i]) continue;
    if (next[next[i]]) return undefined; // two lengths from here
    const text = chars.slice(i, next[i]).join("");
    if (found !== null && found !== text) return undefined;
    found = text;
  }
  return found;
}

/**
 * Batches from the sample ids. In `pattern`, {batch} is the batch (letters,
 * digits and full stops, so that it stops at a separator), * any text (or
 * none), # one or more digits, and anything else itself: "{batch}-*",
 * "Run#_{batch}_*". The whole id must match. Returns { labels, unmatched,
 * ambiguous }: the ids that do not match, and those that match in more than
 * one way with different batches; `labels` is null when there are any.
 * Not a regular expression: the work grows with the length of the id, whatever
 * the pattern.
 */
export function batchesFromPattern(ids, pattern) {
  const [before, after] = parsePattern(pattern);
  const unmatched = [];
  const ambiguous = [];
  const labels = Array.from(ids, (id) => {
    const batch = batchIn(clean(id), before, after);
    if (batch === null) unmatched.push(id);
    if (batch === undefined) ambiguous.push(id);
    return batch;
  });
  return { labels: unmatched.length || ambiguous.length ? null : labels, unmatched, ambiguous };
}

/**
 * A pattern that gives these ids batches, or null: the first token of every
 * id, the last, or the middle one of three, between "-", "_", "/" or spaces.
 * Only one that matches every id one way, with two rows or more per batch on
 * average and at least two batches. A suggestion: it knows nothing of what
 * the tokens mean.
 */
export function suggestPattern(ids) {
  for (const separator of ["-", "_", "/", " "]) {
    if (!ids.length || !clean(ids[0]).includes(separator)) continue;
    const few = Array.from(ids).slice(0, 50);
    for (const pattern of [`{batch}${separator}*`, `*${separator}{batch}`, `*${separator}{batch}${separator}*`]) {
      const { labels } = batchesFromPattern(few, pattern).labels ? batchesFromPattern(ids, pattern) : { labels: null };
      const count = labels ? new Set(labels).size : 0;
      if (count >= 2 && count * 2 <= ids.length) return pattern;
    }
  }
  return null;
}

/**
 * Batches as runs of rows in file order. `sourceRows`: the row of the file
 * (0-based) each row came from, for every row of the file, calibration and
 * test together (a batch may cross the split). `runs`: a number (every so many
 * rows, the last run what is left), a list of lengths that add up to the rows
 * of the file, or either as text ("12"; "12, 12, 9"). Labels B1, B2, ...
 */
export function batchesFromRuns(sourceRows, runs) {
  const rows = sourceRows.length;
  const seen = new Uint8Array(rows);
  for (const row of sourceRows) {
    if (!Number.isInteger(row) || row < 0 || row >= rows || seen[row]) throw new Error("Runs of rows need every row of the file, once.");
    seen[row] = 1;
  }
  let wanted = runs;
  if (typeof runs === "string") {
    const words = runs.trim().split(/\s*[,;]\s*|\s+/);
    if (!words.every((word) => /^\d+$/.test(word))) throw new Error('Give the rows per batch ("12"), or the length of every run in file order ("12, 12, 9").');
    wanted = words.length === 1 ? Number(words[0]) : words.map(Number);
  }
  const lengths = typeof wanted === "number" ? null : Array.from(wanted);
  if (!(lengths ?? [wanted]).every((length) => Number.isSafeInteger(length) && length >= 1)) throw new Error("Every run needs at least one row, in whole numbers.");
  if (!lengths) return Array.from(sourceRows, (row) => `B${Math.floor(row / wanted) + 1}`);
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total !== rows) throw new Error(`The runs add up to ${total} rows; the file has ${rows}.`);
  const batchOf = lengths.flatMap((length, k) => Array(length).fill(`B${k + 1}`));
  return Array.from(sourceRows, (row) => batchOf[row]);
}

/**
 * Batches from a table of ids and batches (csv.js readBatchTable: { ids,
 * labels }). Every id must be in the table exactly once. Returns { labels,
 * unmatched, repeated, extra }: the ids the table does not have, those it has
 * more than once, and how many of its rows belong to no id here (ignored);
 * `labels` is null when an id is missing or repeated.
 */
export function batchesFromTable(ids, table) {
  const rowsOf = new Map();
  table.ids.forEach((text, row) => {
    const id = clean(text);
    if (rowsOf.has(id)) rowsOf.get(id).push(row);
    else rowsOf.set(id, [row]);
  });
  const unmatched = [];
  const repeated = [];
  const used = new Set();
  const labels = Array.from(ids, (id) => {
    const rows = rowsOf.get(clean(id)) ?? [];
    const again = used.has(rows[0]); // an earlier id here took these rows
    if (!rows.length) unmatched.push(id);
    if (rows.length > 1 || again) repeated.push(id);
    if (!again) rows.forEach((row) => used.add(row));
    return clean(table.labels[rows[0]]);
  });
  return { labels: unmatched.length || repeated.length ? null : labels, unmatched, repeated, extra: table.ids.length - used.size };
}

/** { rows, count, smallest, largest, sizes: [[batch, rows]] in order of first appearance }. */
export function batchSummary(labels) {
  const sizes = [...sizesOf(labels)];
  const rows = sizes.map(([, size]) => size);
  const [smallest, largest] = rows.reduce(([low, high], size) => [Math.min(low, size), Math.max(high, size)], [Infinity, 0]);
  return { rows: labels.length, count: sizes.length, smallest, largest, sizes };
}

// ------------------------------------------------------------ folds

/**
 * Folds that keep batches whole: the engine's design for as many rows as
 * there are batches (`engine.makeFoldIds`, the start module), with batches in
 * order of first appearance, given to their rows. method: "loo" (one batch at
 * a time), "venetian" (every k-th batch) or "contiguous" (neighbouring
 * batches). As pw.makeSplits(data, { method, groups: true, numFolds }).
 * Shuffled batches (its "group" design) need that function: it evens out the
 * folds' sizes and has its own random numbers.
 */
export function wholeBatchFolds(engine, labels, method, folds) {
  if (!["loo", "venetian", "contiguous"].includes(method)) throw new Error(`Whole-batch folds are made here for "loo", "venetian" and "contiguous", not "${method}".`);
  const { codes, names } = batchCodes(labels);
  if (names.length < 2) throw new Error("Keeping batches whole needs at least two batches.");
  if (method !== "loo" && !(Number.isInteger(folds) && folds >= 2 && folds <= names.length)) throw new Error(`${names.length} batches make 2 to ${names.length} folds, not ${folds}.`);
  const ofBatch = engine.makeFoldIds(names.length, method, method === "loo" ? names.length : folds, 1, 0);
  return Uint32Array.from(codes, (code) => ofBatch[code]);
}

/** The batches with rows in more than one fold (each trains the model that predicts it), in order of first appearance. Rows in no fold (-1, excluded) do not count. */
export function leakedBatches(foldIds, labels) {
  if (foldIds.length !== labels.length) throw new Error(`${foldIds.length} fold ids for ${labels.length} batch labels.`);
  const foldOf = new Map();
  const split = new Set();
  for (let i = 0; i < labels.length; i++) {
    if (foldIds[i] < 0) continue;
    if (!foldOf.has(labels[i])) foldOf.set(labels[i], foldIds[i]);
    else if (foldOf.get(labels[i]) !== foldIds[i]) split.add(labels[i]);
  }
  return [...foldOf.keys()].filter((label) => split.has(label));
}

/** The batches of the test rows that calibration rows have too, in order of first appearance in the test rows. */
export function sharedBatches(calibration, test) {
  const known = new Set(calibration);
  return [...new Set(test)].filter((label) => known.has(label));
}

/**
 * Where every batch is, one entry per batch and set: { batch, set ("cal" or
 * "test"), index (its rows in the model, or in the test set), rows (how many),
 * excluded (calibration rows left out), parts ([fold, rows] in fold order;
 * none for the test set), split (rows in more than one fold), shared (rows of
 * the model and test rows) }. `foldIds`: a fold per calibration row, -1 for an
 * excluded one. The calibration batches come in the order of their first
 * fold, those without a row in the model last; the test batches as met.
 */
export function batchTable({ calibration, foldIds, test = [] }) {
  if (foldIds.length !== calibration.length) throw new Error(`${foldIds.length} fold ids for ${calibration.length} batch labels.`);
  const entries = (set, labels, foldOf) => {
    const found = new Map();
    labels.forEach((batch, i) => {
      if (!found.has(batch)) found.set(batch, { batch, set, index: [], excluded: 0, folds: new Map() });
      const entry = found.get(batch);
      const fold = foldOf?.[i];
      if (fold < 0) return void entry.excluded++;
      entry.index.push(i);
      if (foldOf) entry.folds.set(fold, (entry.folds.get(fold) ?? 0) + 1);
    });
    return found;
  };
  const cal = entries("cal", calibration, foldIds);
  const tested = entries("test", test, null);
  const finish = ({ folds, ...entry }) => {
    const parts = [...folds].sort((a, b) => a[0] - b[0]);
    return { ...entry, rows: entry.index.length, parts, split: parts.length > 1, shared: Boolean(cal.get(entry.batch)?.index.length && tested.has(entry.batch)) };
  };
  const first = ({ parts }) => parts[0]?.[0] ?? Infinity;
  // (A stable sort: batches of one fold stay as met. Infinity - Infinity is not a number, hence the test.)
  return [...[...cal.values()].map(finish).sort((a, b) => (first(a) === first(b) ? 0 : first(a) - first(b))), ...[...tested.values()].map(finish)];
}

/** { rmse, bias } of the rows `index` of `errors` (predicted minus measured): one batch's root mean squared and mean error. NaN without rows. */
export function errorsOf(errors, index) {
  let squares = 0;
  let sum = 0;
  for (const i of index) {
    squares += errors[i] ** 2;
    sum += errors[i];
  }
  return { rmse: Math.sqrt(squares / index.length), bias: sum / index.length };
}

// ------------------------------------------------------------ scores

/** Rows per batch: Map of code or name to count. */
function sizesOf(labels) {
  const sizes = new Map();
  for (const label of labels) sizes.set(label, (sizes.get(label) ?? 0) + 1);
  return sizes;
}

/**
 * The root mean squared error of `errors` (one per row) in the three units:
 *   batch  every batch equal: sqrt(mean of the batches' mean squared errors)
 *   row    every row equal: sqrt(mean squared error)
 *   mean   the mean of the batches' root mean squared errors
 * as pw.evaluate(..., { by: "group" }).rmseByGroup (equalGroup, pooled,
 * meanGroup). `mean` is not the mean over folds of PATworks' Aggregation
 * "mean-fold" when a fold holds several batches. NaN without rows.
 */
export function batchScores(errors, labels) {
  if (errors.length !== labels.length) throw new Error(`${errors.length} errors for ${labels.length} batch labels.`);
  // In units of a power of two near the largest error, so that no square overflows or vanishes.
  const largest = errors.reduce((m, e) => Math.max(m, Math.abs(e)), 0);
  const unit = largest > 0 && Number.isFinite(largest) ? 2 ** Math.max(-1022, Math.min(1023, Math.floor(Math.log2(largest)))) : 1;
  const sums = new Map();
  let sum = 0;
  errors.forEach((e, i) => {
    const square = (e / unit) ** 2;
    sum += square;
    sums.set(labels[i], (sums.get(labels[i]) ?? 0) + square);
  });
  const sizes = sizesOf(labels);
  const squares = [...sums].map(([label, s]) => s / sizes.get(label));
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  return { batch: unit * Math.sqrt(mean(squares)), row: unit * Math.sqrt(sum / errors.length), mean: unit * mean(squares.map(Math.sqrt)) };
}

/** The number of components with the lowest error in each unit; ties go to the fewest. `curves`: { batch, row, mean }, the RMSECV of 1, 2, ... components. */
export function bestByUnit(curves) {
  const lowest = (curve) => curve.reduce((best, value, k) => (value < curve[best] ? k : best), 0) + 1;
  return Object.fromEntries(BATCH_UNITS.map((unit) => [unit, lowest(curves[unit])]));
}

/**
 * One factor per row, sqrt(rows / (batches x rows of its batch)): errors
 * multiplied by it have the equal-batch RMSE as their equal-row RMSE, so a
 * test of paired errors over rows (the van der Voet rule) then tests the
 * equal-batch errors. All 1 when the batches are equally large.
 */
export function equalBatchScales(labels) {
  const sizes = sizesOf(labels);
  return Float64Array.from(labels, (label) => Math.sqrt(labels.length / (sizes.size * sizes.get(label))));
}

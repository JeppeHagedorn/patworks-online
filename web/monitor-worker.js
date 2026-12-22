// The monitoring view's worker (monitor.html, monitor.js): reads the files
// picked in the view and runs patworks.js's monitoring calls away from the
// page, so the view stays usable and Stop can always end a run (the page
// terminates this worker and starts a new one on the next run).
//
// Every job carries what it needs (the File objects themselves, cheap to
// post, and the options), so a new worker after Stop needs nothing else;
// datasets read and calibrations fitted are cached by their files and
// settings while this worker lives (a few of each: older ones are dropped and
// their models freed). Nothing leaves the device: the files are read here,
// and the only requests are for the app's own files.

import * as pw from "./patworks.js";
import { preprocessCalls, isPreprocessToken, canonicalPreprocess, describePreprocess, keptRanges, isModelKind } from "./analysis.js";

// TEST ONLY (tools/check_monitor_page.mjs, through the page's
// __patworksTestOnlyMonitorWorker): a slow engine start, or one that fails.
// Absent from every worker the page starts by itself.
const testOnly = new URL(self.location.href).searchParams;
const ready = (async () => {
  const delay = Number(testOnly.get("testOnlyLoadDelayMs")) || 0;
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  if (testOnly.get("testOnlyFailLoad")) throw new Error("the engine failed to load (test only)");
  await pw.load();
})();

// ------------------------------------------------------------------ files

const KINDS = [
  ["jcamp", /\.(jdx|dx|jcamp)$/i],
  ["spc", /\.spc$/i],
  ["opus", /\.(opus|\d+)$/i],
  ["mrspectra", /\.mrspectra$/i],
  ["sidecar", /\.json$/i],
  ["table", /\.(csv|tsv|txt)$/i],
];
const SPECTRA_KINDS = ["jcamp", "spc", "opus", "mrspectra"];
const FORMAT_NAMES = { jcamp: "JCAMP-DX", spc: "SPC", opus: "OPUS", mrspectra: "MRSpectra" };
const OPUS_SIGNATURE = [0x0a, 0x0a, 0xfe, 0xfe];
const hasOpusSignature = (bytes) => bytes.length >= 4 && OPUS_SIGNATURE.every((b, k) => bytes[k] === b);
const kindOf = (name) => KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? "other";
const stemOf = (name) => name.replace(/(.)\.[^.]*$/, "$1").normalize("NFC").toLowerCase();
const MAX_BYTES = 200e6;
const MIN_WINDOW_COLUMNS = 10; // as the workbench

const utf16 = (bytes) => (bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null);

/** Text of a file as the main page reads a spectra CSV (UTF-8, UTF-16 with a mark, else Windows-1252). */
function decodeText(bytes) {
  if (utf16(bytes)) return { text: new TextDecoder(utf16(bytes)).decode(bytes) };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), windows1252: true };
  }
}

/**
 * A file as the main page hands instrument files to the readers (app.js
 * readAttachment): bytes for SPC and MRSpectra by name and for OPUS by its
 * signature; text when it starts with a UTF-16 mark or is valid UTF-8;
 * otherwise bytes if it holds a NUL byte, else Windows-1252 text.
 */
function attachmentOf(name, bytes) {
  if (/\.(spc|mrspectra)$/i.test(name) || hasOpusSignature(bytes)) return bytes;
  if (utf16(bytes)) return new TextDecoder(utf16(bytes)).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.includes(0) ? bytes : new TextDecoder("windows-1252").decode(bytes);
  }
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const fail = (message, code = "INVALID_FILES") => Object.assign(new Error(message), { code });

/** The readers, as the main page (and the generated code) call them. */
const READERS = {
  jcamp: (names, files) => pw.datasets.fromJCAMP(names.map((name) => ({ name, text: files[name] }))),
  spc: (names, files) => pw.datasets.fromSPC(names.map((name) => ({ name, bytes: files[name] }))),
  opus: (names, files) => pw.datasets.fromOPUS(names.map((name) => ({ name, bytes: files[name] }))),
  mrspectra: (pairs, files) => pw.datasets.fromMRSpectra(pairs.map(([name, json]) => ({ name, bytes: files[name], json: files[json] }))),
};

/**
 * A small cache that forgets its oldest entries past `size` entries or past
 * `budget` bytes in all (`weigh` gives an entry's bytes; the newest entry is
 * always kept), calling `drop` on each one it forgets.
 */
function boundedCache(size, drop = () => {}, { budget = Infinity, weigh = () => 0 } = {}) {
  const map = new Map();
  const total = () => [...map.values()].reduce((sum, entry) => sum + weigh(entry), 0);
  return {
    get: (key) => map.get(key),
    has: (key) => map.has(key),
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > 1 && (map.size > size || total() > budget)) {
        const [oldest, entry] = map.entries().next().value;
        map.delete(oldest);
        drop(entry);
      }
    },
  };
}

// Files read: at most 6, and at most 256 MB of spectra together (an iPad's tab has little memory).
const cache = boundedCache(6, () => {}, { budget: 256e6, weigh: (read) => read.dataset.X.byteLength });
const keyOf = (files) => files.map((f) => `${f.name}|${f.size}|${f.lastModified}`).join("\n");

/**
 * Spectra from the files picked: one CSV (one spectrum per row), or
 * instrument files (JCAMP-DX, SPC, OPUS, MRSpectra with sidecars), with at
 * most one reference table. Returns { dataset, plan, digest, notes, timed }
 * where plan describes the reading for the generated code ({ csv } or
 * { jcamp, spc, opus, mrspectra, table }) and digest is the SHA-256 the main
 * page keys the same files by (a saved analysis names it).
 */
async function readFiles(files, { needTable = false } = {}) {
  if (!files?.length) throw fail("No files were picked.");
  const key = keyOf(files);
  if (cache.has(key)) return cache.get(key);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_BYTES) throw fail(`The files are ${(total / 1e6).toFixed(0)} MB together; this view reads up to ${MAX_BYTES / 1e6} MB.`);
  const entries = [];
  for (const file of [...files].sort(byName)) entries.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const names = entries.map((e) => e.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) throw fail(`Two of the files are called ${twice}.`);
  const kinds = new Map(entries.map((e) => [e.name, hasOpusSignature(e.bytes) ? "opus" : kindOf(e.name)]));
  let out;
  if (entries.length === 1 && ["table", "other"].includes(kinds.get(entries[0].name))) {
    const [e] = entries;
    const { text, windows1252 } = decodeText(e.bytes);
    const dataset = pw.datasets.fromCSV(text, { name: e.name });
    out = {
      dataset,
      plan: { csv: e.name },
      digest: await sha256Hex(new TextEncoder().encode(text)),
      notes: windows1252 ? [`${e.name} is not UTF-8; it was read as Windows-1252.`] : [],
      timed: false,
      what: e.name,
    };
  } else {
    const groups = { jcamp: [], spc: [], opus: [], mrspectra: [], sidecar: [], table: [], other: [] };
    for (const e of entries) groups[kinds.get(e.name)].push(e.name);
    if (groups.other.length) throw fail(`${groups.other.slice(0, 3).join(", ")} ${groups.other.length > 1 ? "are" : "is"} not JCAMP-DX, SPC, OPUS, MRSpectra or a table (.csv, .tsv, .txt).`);
    // MRSpectra binaries and sidecars pair by name, whatever the case or accent form: two of one name are ambiguous.
    for (const kind of ["mrspectra", "sidecar"]) {
      const seen = new Map();
      for (const name of groups[kind]) {
        if (seen.has(stemOf(name))) {
          throw fail(`${seen.get(stemOf(name))} and ${name} are two ${kind === "sidecar" ? "sidecars" : "MRSpectra binaries"} of one name (paired by name, whatever the case or accent form), so it is not clear which to read. Pick one of them.`);
        }
        seen.set(stemOf(name), name);
      }
    }
    const sidecars = new Map(groups.sidecar.map((name) => [stemOf(name), name]));
    const lonely = groups.mrspectra.filter((name) => !sidecars.has(stemOf(name)));
    if (lonely.length) throw fail(`${lonely[0]} needs its sidecar (${lonely[0].replace(/\.[^.]*$/, "")}.json): pick both.`);
    const binaries = new Set(groups.mrspectra.map(stemOf));
    const loose = groups.sidecar.filter((name) => !binaries.has(stemOf(name)));
    if (loose.length) throw fail(`${loose[0]} is not the sidecar of an MRSpectra file picked with it (run1.json goes with run1.mrspectra).`);
    if (!SPECTRA_KINDS.some((kind) => groups[kind].length)) throw fail("Pick one CSV file of spectra, or instrument files (JCAMP-DX, SPC, OPUS or MRSpectra) with at most one reference table.");
    if (groups.table.length > 1) throw fail(`There are ${groups.table.length} tables; pick at most one reference table with the spectra.`);
    if (needTable && !groups.table.length) throw fail("A calibration needs reference values: pick the spectra together with one reference table (an id column and one column of reference values).");
    const files = Object.fromEntries(entries.map((e) => [e.name, attachmentOf(e.name, e.bytes)]));
    const plan = {
      jcamp: groups.jcamp,
      spc: groups.spc,
      opus: groups.opus,
      mrspectra: groups.mrspectra.map((name) => [name, sidecars.get(stemOf(name))]),
      table: groups.table[0] ?? null,
    };
    const reads = SPECTRA_KINDS.filter((kind) => plan[kind].length).map((kind) => READERS[kind](plan[kind], files));
    let dataset = reads.length > 1 ? pw.datasets.stack(reads) : reads[0];
    if (plan.table) dataset = pw.datasets.withReferences(dataset, files[plan.table], { name: plan.table });
    // The SHA-256 of a sha256sum-style listing of every file, sorted by name, as the main page keys a set of files.
    const listing = [];
    for (const e of entries) listing.push(`${await sha256Hex(e.bytes)}  ${e.name}\n`);
    const parts = SPECTRA_KINDS.filter((kind) => groups[kind].length).map((kind) => (groups[kind].length === 1 ? groups[kind][0] : `${groups[kind].length} ${FORMAT_NAMES[kind]} files`));
    out = {
      dataset,
      plan,
      digest: await sha256Hex(new TextEncoder().encode(listing.join(""))),
      notes: [],
      timed: dataset.sourceRows.every((r) => Number.isFinite(stampOf(dataset, r))),
      what: [...parts, ...(plan.table ? [plan.table] : [])].join(" and "),
    };
  }
  cache.set(key, out);
  return out;
}

/** Milliseconds of a row's acquisition time stamp (an ISO time without zone, read as UTC), or NaN. */
function stampOf(dataset, sourceRow) {
  const s = dataset.source?.spectra?.[sourceRow]?.timestamp;
  return typeof s === "string" ? Date.parse(`${s}Z`) : NaN;
}

const isFixedOrder = (read) => Boolean(read.plan.csv || read.plan.example);
/** The order actually used: by time only when every spectrum has a time. */
const effectiveOrder = (read, order) => (isFixedOrder(read) ? "file" : order === "time" && read.timed ? "time" : "name");

// Seconds per unit of a CSV time column, by its unit (none: seconds).
const TIME_UNITS = { "": 1, s: 1, sec: 1, secs: 1, second: 1, seconds: 1, ms: 0.001, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600 };

/**
 * The rows of a read in acquisition order: a CSV in its row order;
 * instrument files by time stamp, ties by file name (numbers in names
 * compared as numbers) and then position in the file ("time"), or by file
 * name and position ("name"). Returns { dataset, times (seconds from the
 * first scan, or null), order (the one used), timeScale }.
 */
function ordered(read, order, timeSource) {
  let data = read.dataset;
  const used = effectiveOrder(read, order);
  if (used !== "file") {
    const spectrum = (i) => data.source.spectra[data.sourceRows[i]];
    const t = data.ids.map((_, i) => stampOf(data, data.sourceRows[i]));
    const byFile = (a, b) => spectrum(a).file.localeCompare(spectrum(b).file, undefined, { numeric: true }) || spectrum(a).index - spectrum(b).index;
    const positions = [...data.ids.keys()].sort(used === "time" ? (a, b) => t[a] - t[b] || byFile(a, b) : byFile);
    data = data.take(positions);
  }
  let times = null;
  let timeScale = null;
  if (timeSource === "files") {
    if (isFixedOrder(read) || !read.timed) throw fail("These spectra carry no acquisition times.", "NO_TIME");
    const t = data.ids.map((_, i) => stampOf(data, data.sourceRows[i]));
    times = t.map((v) => (v - t[0]) / 1000);
  } else if (timeSource === "column") {
    if (!read.plan.csv || !data.responseName) throw fail("This file has no value column to read times from.", "NO_TIME");
    const unit = (data.responseUnit ?? "").trim().toLowerCase();
    if (!Object.hasOwn(TIME_UNITS, unit)) throw fail(`The ${data.responseName} column is in "${data.responseUnit}", not a unit of time this view knows (s, ms, min, h; none means seconds).`, "NO_TIME");
    timeScale = TIME_UNITS[unit];
    times = Array.from(data.y, (v) => v * timeScale);
    if (!times.every(Number.isFinite)) throw fail(`The ${data.responseName} column has missing values, so it cannot give every scan a time.`, "NO_TIME");
  }
  return { dataset: data, times, order: used, timeScale };
}

/** A summary of a read for the page: what it holds and how it can be ordered and timed. */
function summary(read, order) {
  const d = read.dataset;
  const finiteY = Array.from(d.y).filter(Number.isFinite).length;
  const used = effectiveOrder(read, order);
  let firstIds = d.ids;
  try {
    firstIds = ordered(read, used, "none").dataset.ids;
  } catch {
    // reported when the job runs
  }
  return {
    what: read.what,
    rows: d.rows,
    cols: d.cols,
    axisFirst: d.axis[0],
    axisLast: d.axis[d.cols - 1],
    axisMin: Math.min(d.axis[0], d.axis[d.cols - 1]),
    axisMax: Math.max(d.axis[0], d.axis[d.cols - 1]),
    axisName: d.axisName,
    axisUnit: d.axisUnit,
    responseName: d.responseName,
    responseUnit: d.responseUnit,
    references: finiteY,
    roles: { calibration: d.roles.filter((r) => r === "calibration").length, test: d.roles.filter((r) => r === "test").length },
    groups: d.groups ? d.groupNames().length : 0,
    csv: Boolean(read.plan.csv),
    example: read.plan.example ?? null,
    plan: read.plan,
    timed: read.timed,
    order: used,
    firstIds: firstIds.slice(0, 3),
    lastId: firstIds[firstIds.length - 1],
    notes: read.notes,
    digest: read.digest,
  };
}

// ------------------------------------------------------------- examples

let beer = null;
async function loadBeer() {
  beer ??= await pw.datasets.load("beer");
  return beer;
}

/** The recipe's simulated blend: the calibration beers converging on their mean spectrum, X_i = m + (x_i - m) exp(-i/6). */
async function exampleBlend() {
  const cal = (await loadBeer()).role("calibration");
  const n = cal.rows;
  const p = cal.cols;
  const mean = new Float64Array(p);
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) mean[j] += cal.X[i * p + j] / n;
  const X = new Float64Array(n * p);
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) X[i * p + j] = mean[j] + (cal.X[i * p + j] - mean[j]) * Math.exp(-i / 6);
  const dataset = new pw.Dataset({ ...cal, name: "simulated blend", X, y: new Float64Array(n).fill(NaN), responseName: "", responseUnit: "", ids: cal.ids.map((_, i) => `S${i + 1}`) });
  return { dataset, plan: { example: "blend" }, digest: null, notes: [], timed: false, what: "the simulated blend (40 scans from beer, as in the recipe)" };
}

/**
 * The recipe's monitoring sequences from the test beers: "drift" is T1-T20
 * as measured, then T1-T20 again with references 1.5 % Plato lower, so the
 * residuals (prediction - reference) rise by 1.5 from check 21; "band" is
 * the same 40 spectra without references, from check 21 with a Gaussian band
 * (height 0.2, at 1200 nm, SD 20 nm) added: drift in X only.
 */
async function exampleSequence(kind) {
  const test = (await loadBeer()).role("test");
  const n = test.rows;
  const p = test.cols;
  const X = new Float64Array(2 * n * p);
  X.set(test.X, 0);
  X.set(test.X, n * p);
  if (kind === "band") {
    for (let i = n; i < 2 * n; i++) for (let j = 0; j < p; j++) X[i * p + j] += 0.2 * Math.exp(-0.5 * ((test.axis[j] - 1200) / 20) ** 2);
  }
  const y = kind === "band" ? new Float64Array(2 * n).fill(NaN) : Float64Array.from([...test.y, ...Array.from(test.y, (v) => v - 1.5)]);
  const ids = [...test.ids.map((id) => `${id}`), ...test.ids.map((id) => `${id}${kind === "band" ? "+band" : "-1.5"}`)];
  const dataset = new pw.Dataset({
    ...test,
    name: kind === "band" ? "test beers, then with a band" : "test beers, then with a drift",
    X,
    y,
    ids,
    roles: ids.map(() => "test"),
    sourceRows: ids.map((_, i) => i),
    responseName: kind === "band" ? "" : test.responseName,
    responseUnit: kind === "band" ? "" : test.responseUnit,
  });
  return { dataset, plan: { example: kind }, digest: null, notes: [], timed: false, what: kind === "band" ? "the test beers, then again with a band at 1200 nm (no references)" : "the test beers, then again with references 1.5 % Plato lower" };
}

async function exampleBatch(part) {
  const b = await loadBeer();
  const dataset = b.role(part === "reference" ? "calibration" : "test");
  return { dataset, plan: { example: part === "reference" ? "beer-calibration" : "beer-test" }, digest: null, notes: [], timed: false, what: part === "reference" ? "the 40 calibration beers" : "the 20 test beers" };
}

async function source(spec, options) {
  if (spec?.example === "blend") return exampleBlend();
  if (spec?.example === "drift" || spec?.example === "band") return exampleSequence(spec.example);
  if (spec?.example === "beer-calibration") return exampleBatch("reference");
  if (spec?.example === "beer-test") return exampleBatch("new");
  return readFiles(spec?.files ?? [], options);
}

// ------------------------------------------------------------- helpers

const list = (values) => Array.from(values ?? [], (v) => (Number.isFinite(v) ? v : null));
const stepsOf = (token) => preprocessCalls(token, null).map(({ fn, options }) => (options ? pw[fn](structuredClone(options)) : pw[fn]()));

/**
 * The window [from, to] of a dataset: the nearest axis values, as
 * Dataset.window, widened to at least MIN_WINDOW_COLUMNS variables around
 * its centre as the workbench does; the whole axis without a window.
 */
function windowed(dataset, from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return dataset;
  const axis = dataset.axis;
  const nearest = (value) => {
    let best = 0;
    for (let j = 1; j < axis.length; j++) if (Math.abs(axis[j] - value) < Math.abs(axis[best] - value)) best = j;
    return best;
  };
  let first = Math.min(nearest(from), nearest(to));
  let last = Math.max(nearest(from), nearest(to));
  if (last - first + 1 < MIN_WINDOW_COLUMNS && axis.length >= MIN_WINDOW_COLUMNS) {
    const centre = Math.round((first + last) / 2);
    first = Math.max(0, Math.min(axis.length - MIN_WINDOW_COLUMNS, centre - MIN_WINDOW_COLUMNS / 2));
    last = first + MIN_WINDOW_COLUMNS - 1;
  }
  return dataset.window(axis[first], axis[last]);
}

const sameAxis = (a, b) => a.length === b.length && Array.from(a).every((v, j) => v === b[j]);

// ------------------------------------------------------- 1. blend end point

/** Preprocess (row-wise steps only), window and time the scans of a blend. */
async function blendScans(job) {
  const read = await source(job.source);
  const { dataset, times, order, timeScale } = ordered(read, job.order, job.timeSource);
  const token = isPreprocessToken(job.preprocess) ? job.preprocess : "none";
  if (job.relative && token !== "none") throw fail("% RSD needs the scans as measured: after SNV or a derivative the block means are near zero or change sign, so a relative SD means nothing. Choose no preprocessing or plain SD.", "INVALID_OPTION");
  const steps = stepsOf(token);
  const raw = windowed(dataset, job.from, job.to);
  const data = steps.length ? pw.preprocess(raw, steps) : raw;
  return { read, raw, data, steps, times, token, order, timeScale };
}

function mbsdOptions(job, times) {
  return {
    blockSize: job.blockSize,
    statistic: job.statistic,
    relative: job.relative,
    consecutive: job.consecutive,
    ...(job.threshold > 0 ? { threshold: job.threshold } : {}),
    ...(times ? { time: times } : {}),
    ...(times && job.maxGap > 0 ? { maxGap: job.maxGap } : {}),
  };
}

const blockOut = (b) => ({ first: b.first, last: b.last, time: b.time, value: Number.isFinite(b.value) ? b.value : null, below: b.below, gap: b.gap });

async function blend(job) {
  const { read, data, times, token, order, timeScale } = await blendScans(job);
  const options = mbsdOptions(job, times);
  const out = await pw.movingBlockSD(data, options);
  return {
    kind: "blend",
    summary: summary(read, job.order),
    order,
    timeScale,
    ids: data.ids,
    times,
    cols: data.cols,
    axis: [data.axis[0], data.axis[data.cols - 1]],
    preprocess: token,
    preprocessText: describePreprocess(token),
    options: { ...options, time: undefined },
    timed: Boolean(options.time),
    blocks: out.blocks.map(blockOut),
    endPoint: out.endPoint,
  };
}

/**
 * The same scans one at a time through movingBlockStream, each preprocessed
 * on its own as it would be live, `pace` ms apart; then the batch call on the
 * whole run, and how the two compare.
 */
async function replay(job, post) {
  const { read, raw, data, steps, times, token, order, timeScale } = await blendScans(job);
  const options = mbsdOptions(job, times);
  const { time, ...streamOptions } = options;
  const stream = pw.movingBlockStream(streamOptions);
  const blocks = [];
  let streamEnd = null;
  try {
    for (let i = 0; i < raw.rows; i++) {
      const scan = steps.length ? pw.preprocess(raw.take([i]), steps).X : raw.X.subarray(i * raw.cols, (i + 1) * raw.cols);
      const b = stream.push(scan, time ? time[i] : undefined);
      if (b) blocks.push({ first: b.last - job.blockSize + 1, last: b.last, time: b.time, value: Number.isFinite(b.value) ? b.value : null, below: options.threshold ? b.below : null, gap: b.gap, endPoint: b.endPoint });
      post({ type: "progress", scan: i, id: raw.ids[i], rows: raw.rows, block: b ? blocks[blocks.length - 1] : null });
      if (job.pace > 0) await new Promise((resolve) => setTimeout(resolve, job.pace));
    }
    streamEnd = stream.endPoint;
  } finally {
    stream.dispose();
  }
  const batch = await pw.movingBlockSD(data, options);
  let maxDifference = 0;
  let sameBlocks = batch.blocks.length === blocks.length;
  batch.blocks.forEach((b, k) => {
    const s = blocks[k];
    if (!s) return;
    const a = Number.isFinite(b.value) ? b.value : null;
    if ((a === null) !== (s.value === null) || b.last !== s.last || b.gap !== s.gap || (options.threshold && b.below !== s.below)) sameBlocks = false;
    if (a !== null && s.value !== null) maxDifference = Math.max(maxDifference, Math.abs(a - s.value));
  });
  return {
    kind: "replay",
    summary: summary(read, job.order),
    order,
    timeScale,
    ids: raw.ids,
    times,
    cols: data.cols,
    axis: [data.axis[0], data.axis[data.cols - 1]],
    preprocess: token,
    preprocessText: describePreprocess(token),
    options: { ...options, time: undefined },
    timed: Boolean(options.time),
    blocks,
    endPoint: streamEnd === null ? null : { scan: streamEnd, id: raw.ids[streamEnd] },
    batch: { blocks: batch.blocks.map(blockOut), endPoint: batch.endPoint },
    agreement: { sameBlocks, maxDifference, sameEndPoint: (batch.endPoint?.scan ?? null) === streamEnd },
  };
}

// ------------------------------------------------- 2. prediction control chart

const CV_METHODS = ["venetian", "contiguous", "kfold", "loo"];
// Fitted calibrations, the latest two; an older one's model is freed.
const calibrations = boundedCache(2, (c) => c.fitted?.dispose());

/** Validation options for pw.crossValidate, as the main page's code panel writes them. */
function cvOf(method, folds, seed) {
  if (method === "loo") return { method: "loo" };
  if (method === "kfold") return { method: "kfold", folds, seed };
  return { method, folds, blockSize: 1 };
}

/** A saved analysis (the main page's Save analysis file), checked as the main page checks it. */
function analysisSettings(saved, fileName) {
  // Version 4 names the features it needs. The van der Voet rule needs nothing here: the file holds the count it chose.
  const readable = [1, 2, 3].includes(saved?.version) || (saved?.version === 4 && Array.isArray(saved.requires) && saved.requires.length > 0 && saved.requires.every((name) => name === "van-der-voet"));
  if (saved?.schema !== "patworks.analysis" || !readable) throw fail(`${fileName} is not a saved analysis of a version this view reads.`);
  const s = saved.settings && typeof saved.settings === "object" ? saved.settings : {};
  const whole = (low, high) => (v) => Number.isInteger(v) && v >= low && v <= high;
  const rules = {
    preprocess: isPreprocessToken,
    model: isModelKind,
    from: Number.isFinite,
    to: Number.isFinite,
    cvMethod: (v) => CV_METHODS.includes(v),
    folds: whole(2, 20),
    seed: whole(0, 4294967295),
    numComponents: whole(1, 10),
  };
  const bad = Object.entries(rules).filter(([key, ok]) => Object.hasOwn(s, key) && !ok(s[key])).map(([key]) => key);
  if (!Object.hasOwn(s, "numComponents") || bad.length) throw fail(`${fileName} has settings this view cannot fit (${bad.length ? bad.join(", ") : "no numComponents"}); open it in the main page to see why.`);
  const excluded = Array.isArray(s.excluded) ? s.excluded.map((e) => e?.id).filter((id) => typeof id === "string") : [];
  const excludedRanges = Array.isArray(s.excludedRanges) ? s.excludedRanges.filter((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite)) : [];
  const own = (key, fallback) => (Object.hasOwn(s, key) ? s[key] : fallback);
  return {
    preprocess: canonicalPreprocess(own("preprocess", "snv")),
    model: own("model", "pls"),
    from: own("from", 400),
    to: own("to", 2250),
    cvMethod: own("cvMethod", "venetian"),
    folds: own("folds", 5),
    seed: own("seed", 7201),
    lv: s.numComponents,
    excluded,
    excludedRanges,
  };
}

/**
 * Fit the calibration: the bundled beer, spectra with references and simple
 * settings, or a saved analysis of the main page (with its spectra, unless
 * it was made from beer). The reference distribution of the charts is the
 * cross-validated residuals of the calibration rows.
 */
async function calibrate(spec) {
  const key = JSON.stringify({ ...spec, files: spec.files ? keyOf(spec.files) : null, analysis: spec.analysis ? keyOf([spec.analysis]) : null });
  if (calibrations.has(key)) return calibrations.get(key);
  let settings;
  let saved = null;
  let study;
  let read = null;
  if (spec.source === "analysis") {
    if (!spec.analysis) throw fail("Pick a saved analysis (a .json file from Save analysis in the main page).");
    if (spec.analysis.size > 20e6) throw fail(`${spec.analysis.name} is too large for a saved analysis.`);
    try {
      saved = JSON.parse(await spec.analysis.text());
    } catch {
      throw fail(`${spec.analysis.name} is not a saved analysis (not JSON).`);
    }
    settings = analysisSettings(saved, spec.analysis.name);
    const b = await loadBeer();
    if (saved.study?.sha256 === b.source.sha256) {
      study = b;
    } else {
      if (!spec.files?.length) {
        throw fail(`${spec.analysis.name} was made from ${saved.study?.name ?? "other spectra"}; pick ${Array.isArray(saved.study?.files) && saved.study.files.length > 1 ? `those ${saved.study.files.length} files` : "that file"} as well (the spectra stay on this device).`, "NEED_STUDY");
      }
      read = await readFiles(spec.files, { needTable: false });
      if (read.digest !== saved.study?.sha256) throw fail(`The spectra picked are not the ones ${spec.analysis.name} was made from (${saved.study?.name ?? "?"}): their SHA-256 differs.`);
      study = read.dataset;
    }
  } else {
    settings = {
      preprocess: isPreprocessToken(spec.preprocess) ? spec.preprocess : "snv",
      model: isModelKind(spec.model) ? spec.model : "pls",
      from: spec.from,
      to: spec.to,
      cvMethod: CV_METHODS.includes(spec.cvMethod) ? spec.cvMethod : "venetian",
      folds: spec.folds ?? 5,
      seed: spec.seed ?? 7201,
      lv: spec.lv,
      excluded: [],
      excludedRanges: [],
    };
    if (spec.source === "beer") study = await loadBeer();
    else {
      read = await readFiles(spec.files ?? [], { needTable: true });
      study = read.dataset;
    }
  }
  const data = windowed(study, settings.from, settings.to);
  const all = data.role("calibration");
  // Unknown ids among the excluded are ignored and named, as the workbench does.
  const ignoredExclusions = settings.excluded.filter((id) => !all.ids.includes(id));
  const out = new Set(settings.excluded.filter((id) => all.ids.includes(id)));
  const cal = out.size ? all.select(all.ids.filter((id) => !out.has(id))) : all;
  if (!Array.from(cal.y).some(Number.isFinite)) throw fail("The calibration spectra have no reference values.");
  const ranges = keptRanges(Array.from(data.axis), settings.excludedRanges);
  const calls = preprocessCalls(settings.preprocess, ranges);
  const steps = () => calls.map(({ fn, options }) => (options ? pw[fn](structuredClone(options)) : pw[fn]()));
  const modelStep = (lv) => (settings.model === "pcr" ? pw.pcr({ components: lv, scale: false, fitIntercept: true }) : pw.pls({ components: lv, scale: false }));
  const cvOptions = cvOf(settings.cvMethod, settings.folds, settings.seed);
  let lv = settings.lv;
  let curve = null;
  if (lv === "auto") {
    // The main page's rule: the lowest RMSECV of 1-10 components (fewer when the folds support fewer).
    let max = 10;
    for (;;) {
      try {
        curve = await pw.crossValidate(pw.pipeline(...steps(), modelStep(max)), cal, cvOptions);
        break;
      } catch (error) {
        const m = /at most (\d+) components/.exec(error?.message ?? "");
        if (!m || Number(m[1]) >= max || Number(m[1]) < 1) throw error;
        max = Number(m[1]);
      }
    }
    lv = curve.bestComponents;
  }
  const template = pw.pipeline(...steps(), modelStep(lv));
  const cv = await pw.crossValidate(template, cal, cvOptions);
  const fitted = await template.fit(cal);
  try {
    const residuals = Array.from(cv.predictions.values, (p, i) => p - cal.y[i]);
    let reproduction = null;
    if (saved) {
      const kept = saved.results?.outOfFoldPredictions;
      const values = Array.from(cv.predictions.values);
      const numbers = Array.isArray(kept) && kept.every((v) => typeof v === "number" && Number.isFinite(v));
      const comparable = numbers && kept.length === values.length;
      const diff = comparable ? Math.max(...values.map((v, i) => Math.abs(v - kept[i]))) : NaN;
      reproduction = {
        comparable,
        why: comparable ? null : !Array.isArray(kept) ? "it holds no cross-validated predictions" : !numbers ? "its cross-validated predictions are not all numbers" : `it holds ${kept.length} cross-validated predictions for ${values.length} rows here`,
        savedRows: Array.isArray(kept) ? kept.length : 0,
        rows: values.length,
        maxDifference: diff,
        reproduces: comparable && diff <= 1e-9,
        rmsecvSaved: saved.results?.rmsecv ?? null,
      };
    }
    const yMean = cal.y.reduce((t, v) => t + v, 0) / cal.rows;
    const calibration = {
      settings: { ...settings, lv, auto: settings.lv === "auto", excluded: [...out] },
      ignoredExclusions,
      fitted,
      cal,
      rmsecv: cv.rmse,
      curve: curve ? list(curve.rmsecv) : null,
      numFolds: cv.numFolds,
      residuals,
      yMean,
      yMin: Math.min(...cal.y),
      yMax: Math.max(...cal.y),
      reproduction,
      read,
      axis: [cal.axis[0], cal.axis[cal.cols - 1]],
      stepsCode: calls,
      analysisName: spec.analysis?.name ?? null,
      studyName: saved?.study?.name ?? (spec.source === "beer" ? "beer" : read?.what),
      savedVersion: saved?.version ?? null,
      warnings: [...(cv.warnings ?? []), ...(fitted.warnings ?? [])],
    };
    calibrations.set(key, calibration);
    return calibration;
  } catch (error) {
    fitted.dispose();
    throw error;
  }
}

function calibrationOut(c) {
  return {
    settings: c.settings,
    ignoredExclusions: c.ignoredExclusions,
    rmsecv: c.rmsecv,
    curve: c.curve,
    numFolds: c.numFolds,
    rows: c.cal.rows,
    cols: c.cal.cols,
    ids: c.cal.ids,
    references: Array.from(c.cal.y),
    cvResiduals: c.residuals,
    residualSd: sampleSd(c.residuals),
    yMean: c.yMean,
    yMin: c.yMin,
    yMax: c.yMax,
    reproduction: c.reproduction,
    axis: c.axis,
    axisName: c.cal.axisName,
    axisUnit: c.cal.axisUnit,
    responseName: c.cal.responseName,
    responseUnit: c.cal.responseUnit,
    studyName: c.studyName,
    analysisName: c.analysisName,
    savedVersion: c.savedVersion,
    plan: c.read?.plan ?? null,
    preprocessText: describePreprocess(c.settings.preprocess),
    stepsCode: c.stepsCode,
    warnings: c.warnings,
  };
}

function sampleSd(values) {
  const v = values.filter(Number.isFinite);
  const m = v.reduce((t, x) => t + x, 0) / v.length;
  return Math.sqrt(v.reduce((t, x) => t + (x - m) ** 2, 0) / (v.length - 1));
}

async function fitCalibration(job) {
  return { kind: "calibration", calibration: calibrationOut(await calibrate(job.calibration)) };
}

const CHART_KEYS = ["ewma", "upperLimit", "lowerLimit", "cusumPositive", "cusumNegative"];

/**
 * EWMA and CUSUM of `values` on a fitted chart, and the streaming form check
 * by check against it. Every chart object is freed, also on an error.
 */
function chartOf(chartOptions, reference, values) {
  const fittedChart = pw.residualControlChart(chartOptions).fit(reference, { target: 0 });
  let out = null;
  let stream = null;
  try {
    out = fittedChart.update(values);
    stream = fittedChart.stream();
    let same = true;
    let maxDifference = 0;
    values.forEach((v, i) => {
      const row = stream.push(v);
      for (const key of CHART_KEYS) {
        const a = row[key][0];
        const b = out[key][i][0];
        if (Number.isNaN(a) !== Number.isNaN(b)) same = false;
        else if (!Number.isNaN(a)) maxDifference = Math.max(maxDifference, Math.abs(a - b));
      }
      if (row.ewmaAlarm[0] !== out.ewmaAlarm[i][0] || row.cusumAlarm[0] !== out.cusumAlarm[i][0]) same = false;
    });
    const col = (grid) => grid.map((r) => (Number.isFinite(r[0]) ? r[0] : null));
    return {
      chart: {
        options: fittedChart.options,
        referenceTarget: fittedChart.target[0],
        referenceScale: fittedChart.referenceScale[0],
        ewma: col(out.ewma),
        upperLimit: col(out.upperLimit),
        lowerLimit: col(out.lowerLimit),
        cusumPositive: col(out.cusumPositive),
        cusumNegative: col(out.cusumNegative),
        ewmaAlarm: out.ewmaAlarm.map((r) => r[0]),
        cusumAlarm: out.cusumAlarm.map((r) => r[0]),
        available: out.available.map((r) => r[0]),
      },
      stream: { same, maxDifference },
    };
  } finally {
    stream?.dispose();
    out?.chart?.dispose();
    fittedChart.dispose();
  }
}

/**
 * The control chart of a sequence. With references: EWMA and CUSUM of the
 * residuals, referenced on the calibration's cross-validated residuals.
 * Without references there is no such reference for the predictions (their
 * spread is the samples' own variation plus the prediction error), so no
 * EWMA or CUSUM unless the user gives a set point and the process SD: then
 * (prediction - set point) / SD is charted on a reference of SD exactly 1.
 * T² and Q of the new spectra either way.
 */
async function controlChart(job) {
  const c = await calibrate(job.calibration);
  const read = await source(job.sequence);
  const { dataset, order } = ordered(read, job.order, "none");
  const seq = windowed(dataset, c.settings.from, c.settings.to);
  if (!sameAxis(seq.axis, c.cal.axis)) {
    throw fail(
      `The sequence's spectra are not on the calibration's axis: the model uses ${c.cal.cols} points from ${c.cal.axis[0]} to ${c.cal.axis[c.cal.cols - 1]}; the sequence's window has ${seq.cols} from ${seq.axis[0]} to ${seq.axis[seq.cols - 1]}. Spectra are never resampled.`,
      "AXIS_MISMATCH",
    );
  }
  const predictions = Array.from((await c.fitted.predict(seq)).values);
  const references = Array.from(seq.y);
  const withReferences = references.some(Number.isFinite);
  const chartOptions = { lambda: job.lambda, limitMultiplier: job.limitMultiplier, allowance: job.allowance, decisionInterval: job.decisionInterval };
  let mode;
  let values;
  let charted = null;
  if (withReferences) {
    mode = "residual";
    values = predictions.map((p, i) => (Number.isFinite(references[i]) ? p - references[i] : null));
    charted = chartOf(chartOptions, c.residuals, values);
  } else if (Number.isFinite(job.setPoint) && job.processSd > 0) {
    mode = "process";
    values = predictions.map((p) => (p - job.setPoint) / job.processSd);
    // A reference of mean 0 and sample SD exactly 1: the chart is in units of the given process SD.
    charted = chartOf(chartOptions, [-1, 0, 1], values);
  } else {
    mode = "none";
    values = predictions.map(() => null);
  }
  const d = await c.fitted.diagnostics(seq, { confidence: job.confidence });
  return {
    kind: "chart",
    calibration: calibrationOut(c),
    sequence: { ...summary(read, job.order), what: read.what },
    order,
    ids: seq.ids,
    predictions: list(predictions),
    references: list(references),
    withReferences,
    mode,
    setPoint: mode === "process" ? job.setPoint : null,
    processSd: mode === "process" ? job.processSd : null,
    values: values.map((v) => (Number.isFinite(v) ? v : null)),
    chart: charted?.chart ?? null,
    stream: charted?.stream ?? null,
    diagnostics: {
      confidence: job.confidence,
      limits: d.limits,
      t2: d.rows.map((r) => (Number.isFinite(r.t2) ? r.t2 : null)),
      q: d.rows.map((r) => (Number.isFinite(r.q) ? r.q : null)),
      t2Ratio: d.rows.map((r) => (Number.isFinite(r.t2Ratio) ? r.t2Ratio : null)),
      qRatio: d.rows.map((r) => (Number.isFinite(r.qRatio) ? r.qRatio : null)),
    },
  };
}

// ---------------------------------------------------------- 3. batch monitor

async function batchMonitor(job) {
  const ref = await source(job.reference);
  const batch = await source(job.batch);
  const refData = windowed(ref.dataset, job.from, job.to);
  const batchData = windowed(batch.dataset, job.from, job.to);
  if (!sameAxis(refData.axis, batchData.axis)) throw fail(`The new batch is not on the reference spectra's axis (${batchData.cols} points from ${batchData.axis[0]} against ${refData.cols} from ${refData.axis[0]}). Spectra are never resampled.`, "AXIS_MISMATCH");
  const token = isPreprocessToken(job.preprocess) ? job.preprocess : "none";
  const options = {
    numComponents: job.numComponents,
    confidence: job.confidence,
    limitMethod: job.limitMethod,
    numBins: job.numBins,
    psiThreshold: job.psiThreshold,
    meanShiftThreshold: job.meanShiftThreshold,
    preprocessing: stepsOf(token),
  };
  const monitor = await pw.batchMonitor(options).fit(refData);
  let stream = null;
  try {
    const report = await monitor.compare(batchData);
    stream = monitor.stream();
    let same = true;
    let maxDifference = 0;
    for (let i = 0; i < batchData.rows; i++) {
      const r = stream.push(batchData.X.subarray(i * batchData.cols, (i + 1) * batchData.cols), batchData.ids[i]);
      for (const [a, b] of [[r.q, report.q[i]], [r.t2, report.t2[i]]]) {
        if (Number.isNaN(a) !== Number.isNaN(b)) same = false;
        else if (!Number.isNaN(a)) maxDifference = Math.max(maxDifference, Math.abs(a - b));
      }
      if (r.qExceeded !== report.qExceeded[i] || r.t2Exceeded !== report.t2Exceeded[i]) same = false;
    }
    const s = stream.summary();
    s.psi.forEach((v, j) => {
      const b = report.psi[j];
      if (Number.isNaN(v) !== Number.isNaN(b)) same = false;
      else if (!Number.isNaN(v)) maxDifference = Math.max(maxDifference, Math.abs(v - b));
    });
    if (s.psiFlag !== report.psiFlag || s.meanShiftFlag !== report.meanShiftFlag) same = false;
    return {
      kind: "batch",
      reference: summary(ref),
      batch: summary(batch),
      preprocess: token,
      preprocessText: describePreprocess(token),
      options: { ...options, preprocessing: undefined },
      ids: batchData.ids,
      axis: Array.from(monitor.axis),
      axisName: refData.axisName,
      axisUnit: refData.axisUnit,
      numComponents: monitor.numComponents,
      numSamples: monitor.numSamples,
      thresholdMethod: monitor.thresholdMethod,
      warnings: monitor.warnings,
      qLimit: report.qLimit,
      t2Limit: report.t2Limit,
      definedT2: report.definedT2,
      q: list(report.q),
      t2: list(report.t2),
      qExceeded: report.qExceeded,
      t2Exceeded: report.t2Exceeded,
      psi: list(report.psi),
      psiFlag: report.psiFlag,
      standardizedMeanShift: list(report.standardizedMeanShift),
      meanShiftFlag: report.meanShiftFlag,
      stream: { same, maxDifference },
    };
  } finally {
    stream?.dispose();
    monitor.dispose();
  }
}

// ------------------------------------------------------------------ messages

async function open(job) {
  const read = await source(job.source, { needTable: false });
  return { kind: "open", summary: summary(read, job.order) };
}

const JOBS = { open, blend, replay, calibration: fitCalibration, chart: controlChart, batch: batchMonitor };

self.onmessage = async ({ data }) => {
  const post = (message) => self.postMessage({ ...message, seq: data.seq });
  try {
    await ready;
    const run = JOBS[data.job?.kind];
    if (!run) throw new Error(`Unknown job ${data.job?.kind}.`);
    const out = await run(data.job, post);
    post({ type: "result", out });
  } catch (error) {
    post({ type: "error", message: error?.message ?? String(error), code: error?.code ?? null });
  }
};
ready.then(
  () => self.postMessage({ type: "ready" }),
  (error) => self.postMessage({ type: "load-failed", message: error?.message ?? String(error) }),
);

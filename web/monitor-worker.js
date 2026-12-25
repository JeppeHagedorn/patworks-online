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
import { columnsToChoose, fileColumns, isOrderName, readOrderColumn } from "./csv.js";
import { RECIPE_MODELS, isRecipeModel, preprocessCalls, isPreprocessToken, canonicalPreprocess, describePreprocess, keptRanges, isModelKind, NOISE_REMOVED, beforeCorrection, changedNumbers, gapWords, gapsDiffer, gapsRecord, newerFormat, plainWords, spectraGaps } from "./analysis.js";
import { greatest, least } from "./fit-core.js";
import { leakedBatches } from "./batches.js";
import { declared, planOf } from "./contract.js";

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
 *
 * `sequence` (new spectra to predict): a column of a CSV beside the spectrum
 * can be the order or time of the rows: { column } names it, null takes none,
 * undefined takes one headed time, date, order, ... when there is one (as
 * patworks.app.Predict takes a Samples column Time). It is then never read as
 * the references; `out.order` holds it. { reference } likewise names the
 * column of the references (null: none; undefined: see referenceOf).
 * `out.columns` holds every column of the file beside the spectra.
 *
 * `reading`: the reading options of a saved analysis, for what the reader
 * cannot tell of the columns: { group }, or all of them (readingOf). Its file
 * must be the one it was made from: `those(digest)` throws for any other,
 * before the file is read so. `side`: with what the columns beside the spectra
 * are (columnsToChoose, without their entries), for the key of its study.
 */
async function readFiles(files, { needTable = false, sequence = null, reading = null, those = null, side = false } = {}) {
  if (!files?.length) throw fail("No files were picked.");
  const key = keyOf(files) + (sequence ? `\ncolumns ${JSON.stringify([sequence.column, sequence.reference].map((c) => c ?? (c === null ? 0 : 1)))}` : "") + (reading === null ? "" : `\nreading ${JSON.stringify(reading)}`) + (side ? "\nside" : "");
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
    const notes = windows1252 ? [`${e.name} is not UTF-8; it was read as Windows-1252.`] : [];
    const digest = await sha256Hex(new TextEncoder().encode(text));
    those?.(digest);
    let columns = null;
    let order = null;
    let reference = null;
    let csvOptions = reading;
    if (sequence) {
      columns = fileColumns(text);
      const choosable = columns.filter((c) => c.use === "other");
      const picked = sequence.column === undefined ? choosable.find((c) => c.ordering && c.header !== sequence.reference) : choosable.find((c) => c.header === sequence.column);
      if (sequence.column && !picked) throw fail(`${e.name} has no column "${sequence.column}" to order the spectra by.`, "INVALID_ORDER");
      if (picked) {
        if (!picked.ordering && (sequence.blind || hidden.has(studyKeyOf({ digest, plan: { csv: e.name } })))) refuseOrderColumn(picked.header);
        try {
          order = { ...readOrderColumn(text, picked.header), ordering: picked.ordering };
        } catch (error) {
          // Only a column named as an order is quoted: any other could hold references that are hidden (see studiesOf).
          if (error.line && !picked.ordering) error.message = `Line ${error.line}, column "${picked.header}": an order column holds one finite number, or one date and time, per row.`;
          error.message += " Choose another Order column, or none for the file's order.";
          throw Object.assign(error, { columns });
        }
      }
      try {
        reference = referenceOf(columns, picked?.header, sequence.reference, e.name);
      } catch (error) {
        throw Object.assign(error, { columns, order: picked?.header ?? null });
      }
      csvOptions = sequenceCsvOptions(columns, reference);
      const unread = columns.filter((c) => c.header !== reference && c.header !== picked?.header && c.use === "other");
      if (unread.length) {
        const could = reference === null && unread.some((c) => c.values !== "text");
        notes.push(`Not read: ${unread.length > 1 ? "the columns" : "the column"} ${unread.slice(0, 5).map((c) => `"${c.header}"`).join(", ")}${unread.length > 5 ? `, and ${unread.length - 5} more` : ""}${could ? " (choose it under Reference column if it holds the references)" : ""}.`);
      }
    }
    let dataset;
    try {
      dataset = pw.datasets.fromCSV(text, { name: e.name, ...csvOptions });
    } catch (error) {
      if (reference !== null && error.code === "INVALID_NUMBER" && error.details?.column === reference) {
        error.message = `${error.message.replace(/ If the column holds class labels.*$/, "")} Choose another Reference column, or none.`;
        Object.assign(error, { columns, order: order?.header ?? null });
      }
      throw error;
    }
    out = {
      dataset,
      columns,
      order,
      reference,
      plan: { csv: e.name, ...(csvOptions ? { csvOptions } : {}), ...(order ? { orderColumn: order.header } : {}) },
      digest,
      notes,
      timed: false,
      what: e.name,
      side: side ? sideOf(text, false) : null,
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
    // The SHA-256 of a sha256sum-style listing of every file, sorted by name, as the main page keys a set of files.
    const listing = [];
    for (const e of entries) listing.push(`${await sha256Hex(e.bytes)}  ${e.name}\n`);
    const digest = await sha256Hex(new TextEncoder().encode(listing.join("")));
    those?.(digest);
    const files = Object.fromEntries(entries.map((e) => [e.name, attachmentOf(e.name, e.bytes)]));
    const plan = {
      jcamp: groups.jcamp,
      spc: groups.spc,
      opus: groups.opus,
      mrspectra: groups.mrspectra.map((name) => [name, sidecars.get(stemOf(name))]),
      table: groups.table[0] ?? null,
      ...(reading === null ? {} : { options: reading }),
    };
    const reads = SPECTRA_KINDS.filter((kind) => plan[kind].length).map((kind) => READERS[kind](plan[kind], files));
    let dataset = reads.length > 1 ? pw.datasets.stack(reads) : reads[0];
    if (plan.table) dataset = pw.datasets.withReferences(dataset, files[plan.table], { name: plan.table, ...reading });
    const parts = SPECTRA_KINDS.filter((kind) => groups[kind].length).map((kind) => (groups[kind].length === 1 ? groups[kind][0] : `${groups[kind].length} ${FORMAT_NAMES[kind]} files`));
    out = {
      dataset,
      plan,
      digest,
      notes: [],
      timed: dataset.sourceRows.every((r) => Number.isFinite(stampOf(dataset, r))),
      what: [...parts, ...(plan.table ? [plan.table] : [])].join(" and "),
      side: side && plan.table ? sideOf(files[plan.table], true) : null,
    };
  }
  cache.set(key, out);
  return out;
}

const sideOf = (text, table) => columnsToChoose(text, table).columns.map(({ cells, ...column }) => column);

/**
 * The column of a sequence's CSV read as its references, or null: the one
 * `asked` for; without a choice, the only column that could be (not the
 * order used, not named as an order, not text, not counting the rows). A
 * class column is one only when it holds numbers and is the file's only
 * column, as in the reader. With several the user has to choose. The reader
 * finds a column by its header, so one that several columns have is refused.
 */
function referenceOf(columns, order, asked, file) {
  if (asked === null) return null;
  const only = (header) => {
    if (columns.filter((c) => c.header === header).length > 1) throw fail(`Several columns are called "${header}", so which one holds the references is not clear: rename one in the file, or choose another Reference column, or none.`, "AMBIGUOUS_REFERENCE");
    return header;
  };
  if (asked !== undefined) {
    if (asked === order) throw fail(`"${asked}" orders the spectra, so it is not read as the references too: choose another Order column first.`, "INVALID_REFERENCE");
    if (!columns.some((c) => c.header === asked && c.use !== "group")) throw fail(`${file} has no column "${asked}" to read references from.`, "INVALID_REFERENCE");
    return only(asked);
  }
  const readable = (c) => ["number", "mixed", "empty"].includes(c.values);
  const others = columns.filter((c) => c.use === "other" && c.header !== order && !c.ordering && readable(c));
  if (new Set(others.map((c) => c.header)).size > 1) {
    throw fail(`Several columns could hold the references (${others.slice(0, 5).map((c) => `"${c.header}"`).join(", ")}${others.length > 5 ? `, and ${others.length - 5} more` : ""}): choose one under Reference column, or none.`, "AMBIGUOUS_REFERENCE");
  }
  if (others.length) return only(others[0].header);
  const named = columns.filter((c) => c.use !== "group");
  return named.length === 1 && named[0].use === "class" && named[0].values === "number" ? named[0].header : null;
}

/**
 * The fromCSV options that read `reference` (null: no references) and none
 * of the other columns: the view uses no classes, and groups only when one
 * column holds them. Null when the file needs no options.
 */
function sequenceCsvOptions(columns, reference) {
  const groups = columns.filter((c) => c.use === "group").length;
  const ignore = [...new Set(columns.filter((c) => c.header !== reference && (c.use !== "group" || groups > 1)).map((c) => c.header))];
  const only = columns.filter((c) => c.use !== "group").length === 1;
  const options = { ...(reference !== null && !(only && columns.find((c) => c.header === reference).values !== "counter") ? { response: reference } : {}), ...(ignore.length ? { ignore } : {}) };
  return Object.keys(options).length ? options : null;
}

/**
 * The studies of the workbench a read belongs to, by the key its records
 * have: the same file or files (their SHA-256), or beer for the examples.
 */
const studyKeyOf = (read) => {
  if (read.plan?.example) return ["blend", "band", "beer-calibration"].includes(read.plan.example) ? null : "beer";
  return read.digest ? `${read.plan.csv ? "csv" : "spectra"}-${read.digest.slice(0, 16)}` : null;
};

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

// The studies whose test references the workbench hides now (blind mode), as
// the page read them from its records just before it sent the job (see
// blindStudies in monitor.js); set for every job.
let hidden = new Set();
let recorded = new Set(); // those with any record: the browser's record decides, not a saved analysis's own blind state
let plainNotes = {}; // by file: whose study stands under its own key there, where the file does not say it (columns-card.js, noteOf)
let blindSplits = new Set(); // files whose split in use is blind: their own calibration rows hold its test rows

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
    studyKey: studyKeyOf(read),
    hidden: hidden.has(studyKeyOf(read)),
    gaps: gapsOfNew(d) !== null,
    columns: read.columns ?? null,
    orderColumn: read.order ? { header: read.order.header, kind: read.order.kind, ordering: read.order.ordering } : null,
    referenceColumn: read.reference ?? null,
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

/**
 * The studies whose test references the times of a blend may be: those times
 * are a CSV's value column, so they are the references of the study the file
 * is (its SHA-256), and of beer when a scan is one of its spectra and the
 * column is not named as a time. The page hides the blend when one becomes
 * blind; one that is blind now is refused.
 */
async function timeStudies(job, read, raw) {
  if (job.timeSource !== "column") return [];
  await loadBeer();
  const name = read.dataset.responseName;
  const own = studyKeyOf(read);
  const studies = [...(own ? [own] : []), ...(!isOrderName(name) && (sharesRow(beer, read.dataset) || sharesRow(beer, raw)) ? ["beer"] : [])];
  const over = studies.find((key) => hidden.has(key));
  if (over !== undefined) {
    throw fail(
      over === own
        ? `The test set of ${read.what} is blind in the workbench, so its ${name} column is not read here.`
        : `The test set of the bundled beer study is blind in the workbench, and some scans of ${read.what} are its spectra: the ${name} column could be their references, so it is not read here.`,
      "BLIND",
    );
  }
  return studies;
}

// ---- spectra with gaps

/** Gaps filled as the main page fills them at opening: along each spectrum, with a straight line; the nearest value at its ends. */
async function filledAlong(dataset) {
  const imputer = await pw.fittedImputer({ strategy: "interpolate" }).fit(dataset);
  try {
    return await imputer.transform(dataset);
  } finally {
    imputer.dispose();
  }
}

/**
 * The gaps (NaN) of new spectra on the model's window: { rows: how many points
 * of each spectrum, count, spectra, longest: { points, from, to }, nowhere: the
 * runs of points without a value in any of them, [from, to] each }; null without any.
 */
function gapsOfNew({ X, rows, cols, axis }) {
  const each = new Array(rows).fill(0);
  const missing = new Uint32Array(cols);
  let longest = { points: 0 };
  for (let i = 0; i < rows; i++) {
    for (let j = 0, run = 0; j < cols; j++) {
      run = Number.isNaN(X[i * cols + j]) ? run + 1 : 0;
      if (!run) continue;
      each[i]++;
      missing[j]++;
      if (run > longest.points) longest = { points: run, from: axis[j - run + 1], to: axis[j] };
    }
  }
  const count = each.reduce((sum, n) => sum + n, 0);
  if (!count) return null;
  const nowhere = [];
  for (let j = 0; j < cols; j++) if (missing[j] === rows) j > 0 && missing[j - 1] === rows ? (nowhere.at(-1)[1] = axis[j]) : nowhere.push([axis[j], axis[j]]);
  return { rows: each, count, spectra: each.filter((n) => n > 0).length, longest, nowhere };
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
  const studies = await timeStudies(job, read, raw);
  const data = steps.length ? pw.preprocess(raw, steps) : raw;
  return { read, raw, data, steps, times, token, order, timeScale, timeStudies: studies };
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
  const { read, data, times, token, order, timeScale, timeStudies } = await blendScans(job);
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
    timeStudies,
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
  const { read, raw, data, steps, times, token, order, timeScale, timeStudies } = await blendScans(job);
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
      post({ type: "progress", scan: i, id: raw.ids[i], rows: raw.rows, timeStudies, block: b ? blocks[blocks.length - 1] : null });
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
    timeStudies,
    blocks,
    endPoint: streamEnd === null ? null : { scan: streamEnd, id: raw.ids[streamEnd] },
    batch: { blocks: batch.blocks.map(blockOut), endPoint: batch.endPoint },
    agreement: { sameBlocks, maxDifference, sameEndPoint: (batch.endPoint?.scan ?? null) === streamEnd },
  };
}

// ------------------------------------------------- 2. prediction control chart

// "none": no cross-validation; the charts' spread is then the fit's own residuals (as patworks.app.Predict without CV=).
const CV_METHODS = ["venetian", "contiguous", "kfold", "loo", "none"];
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
  const newer = newerFormat(saved, fileName);
  if (newer) throw fail(newer);
  // Version 4 names the features it needs. The van der Voet rule needs nothing here (the file holds the count it
  // chose), nor do the later preprocessing steps, or those of a recipe: the fit has them all, and they are checked below. Batches: the
  // folds are the saved ones where they keep batches whole; the charts' residuals count every row alike. The columns
  // chosen and the gaps filled when the spectra were opened: they are read and filled in the same way (fitOrCached).
  const requires = saved?.version === 4 && Array.isArray(saved.requires) ? saved.requires : [];
  const lacking = requires.filter((name) => !["van-der-voet", "later-preprocessing", "batches", "recipe", "column-choice", "filled-gaps"].includes(name));
  const readable = [1, 2, 3].includes(saved?.version) || (requires.length > 0 && !lacking.length);
  if (saved?.schema !== "patworks.analysis" || !readable) {
    const words = { split: "a calibration/test split chosen in the workbench", classes: isRecipeModel(saved.settings?.model) ? `the classes of ${RECIPE_MODELS[saved.settings.model].name}` : "PLS-DA" };
    const why = lacking.length ? `: it needs ${lacking.slice(0, 5).map((name) => (Object.hasOwn(words, name) ? words[name] : String(name).slice(0, 60))).join(", ")}` : "";
    throw fail(`${fileName} is not a saved analysis of a version this view reads${why}.`);
  }
  const s = saved.settings && typeof saved.settings === "object" ? saved.settings : {};
  if (requires.includes("later-preprocessing") && !Object.hasOwn(s, "preprocess")) throw fail(`${fileName} has settings this view cannot fit (no preprocess); open it in the main page to see why.`);
  if (requires.includes("recipe") !== Object.hasOwn(s, "recipe")) throw fail(`${fileName} has settings this view cannot fit (the steps of its recipe); open it in the main page to see why.`);
  const recipe = requires.includes("recipe") ? savedRecipe(s, fileName) : null;
  const whole = (low, high) => (v) => Number.isInteger(v) && v >= low && v <= high;
  const rules = {
    ...(recipe ? {} : { preprocess: isPreprocessToken }),
    model: isModelKind,
    from: Number.isFinite,
    to: Number.isFinite,
    cvMethod: (v) => v !== "none" && CV_METHODS.includes(v),
    folds: whole(2, 20),
    seed: whole(0, 4294967295),
    numComponents: whole(1, recipe ? recipe.model.components : 10),
  };
  const bad = Object.entries(rules).filter(([key, ok]) => Object.hasOwn(s, key) && !ok(s[key])).map(([key]) => key);
  if (!Object.hasOwn(s, "numComponents") || bad.length) throw fail(`${fileName} has settings this view cannot fit (${bad.length ? bad.join(", ") : "no numComponents"}); open it in the main page to see why.`);
  const excluded = Array.isArray(s.excluded) ? s.excluded.map((e) => e?.id).filter((id) => typeof id === "string") : [];
  const excludedRanges = Array.isArray(s.excludedRanges) ? s.excludedRanges.filter((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite)) : [];
  const own = (key, fallback) => (Object.hasOwn(s, key) ? s[key] : fallback);
  const batches = requires.includes("batches") ? savedBatches(saved, fileName) : null;
  return {
    ...(recipe ? { preprocess: "recipe", recipe } : { preprocess: canonicalPreprocess(own("preprocess", "snv")) }),
    model: own("model", "pls"),
    from: own("from", 400),
    to: own("to", 2250),
    cvMethod: own("cvMethod", "venetian"),
    folds: own("folds", 5),
    seed: own("seed", 7201),
    lv: s.numComponents,
    excluded,
    excludedRanges,
    ...(batches ? { batches } : {}),
  };
}

/**
 * The steps of a saved analysis of a recipe that the main page's controls
 * cannot show (feature "recipe"), read as pw.openRecipe reads a recipe:
 * { name, steps, model }, the model with the most components it allows.
 */
function savedRecipe(s, fileName) {
  const { name, steps, model } = s.recipe ?? {};
  let read;
  try {
    if (typeof name !== "string" || !Array.isArray(steps)) throw new Error("they cannot be read");
    // (As JSON: the spectra that a filter holds are lost to structuredClone and postMessage, which copy only the shape around them.)
    read = JSON.parse(JSON.stringify(pw.openRecipe(JSON.stringify({ schema: "patworks.recipe", version: 1, steps: [...steps, model] })).template.describe()));
  } catch (error) {
    throw fail(`${fileName}: the steps of its recipe cannot be used here: ${plainWords(error)}`);
  }
  const last = read.pop();
  if (isRecipeModel(last.op) && last.op === s.model) throw fail(`${fileName}: its model is ${RECIPE_MODELS[last.op].name}. This view fits PLS and PCR models only; the main page can open the file.`);
  if ({ pls1: "pls", pcr: "pcr" }[last.op] !== s.model) throw fail(`${fileName}: its model is not that of its recipe; open it in the main page to see why.`);
  return { name: name.slice(0, 80), steps: read, model: last };
}

/**
 * The batches of a saved analysis (feature "batches"): { name, group (the
 * column to read as the batches, or null), foldIds (one per calibration row
 * in the model, when the folds keep batches whole, else null), labels (by
 * id), reason (why they do not) }. The folds are those saved: no design is made again here.
 */
function savedBatches(saved, fileName) {
  const b = saved.batches;
  const refuse = (why) => fail(`${fileName} is made with batches this view cannot use (${why}); open it in the main page to see why.`);
  if (!b || typeof b !== "object" || typeof b.whole !== "boolean" || typeof b.name !== "string" || !b.labels || typeof b.labels !== "object") throw refuse("no batches in the form of its version");
  const group = b.readOptions?.group;
  if (group !== undefined && typeof group !== "string") throw refuse("the column of batches is not a name");
  const ids = saved.results?.foldIds;
  if (b.whole && !(Array.isArray(ids) && ids.length && ids.every((v) => Number.isInteger(v) && v >= 0))) throw refuse("no saved folds");
  return { name: b.name, group: group ?? null, whole: b.whole, foldIds: b.whole ? ids : null, labels: b.labels, reason: typeof b.reason === "string" ? b.reason.trim() : "" };
}

/**
 * Fit the calibration: the bundled beer, spectra with references and simple
 * settings, or a saved analysis of the main page (with its spectra, unless
 * it was made from beer). The reference distribution of the charts is the
 * cross-validated residuals of the calibration rows.
 */
async function calibrate(spec) {
  const c = await fitOrCached(spec);
  // The records can change between two runs, so a cached fit is asked too.
  if (blindSplits.has(c.studyKey)) {
    throw fail(
      `The calibration/test split chosen in the workbench for ${c.studyName} is blind, and its test rows are among the calibration rows used here: the fit, its range and its residuals would be computed from hidden references. Lock the model there (or restore the file's roles) first.`,
      "BLIND",
    );
  }
  // Beer's hidden test spectra opened from another file (with references) as calibration rows: the same.
  // Looked for whatever is blind now, so that the page can hide the calibration when beer becomes blind later.
  if (!c.beerRows) {
    await loadBeer();
    c.beerRows = c.studyKey === "beer" ? { test: false, any: false } : { test: sharesRow(beer.role("test"), c.calInFile), any: sharesRow(beer, c.calInFile) };
  }
  if (blindSplits.has("beer") ? c.beerRows.any : hidden.has("beer") && c.beerRows.test) {
    throw fail(`The test set of the bundled beer study is blind in the workbench, and some calibration rows of ${c.studyName} are its test spectra: nothing is fitted to their references. Lock the model there first.`, "BLIND");
  }
  return c;
}

// Spectra are compared where two axes meet; fewer common points than this say nothing.
const MIN_SHARED_POINTS = 5;

/** The columns of two axes (each increasing or decreasing) at the same points (to 1e-9 relative): [[column of a, column of b], ...]. */
function sharedPoints(a, b) {
  const upward = (axis) => [...axis.keys()].sort((i, j) => axis[i] - axis[j]);
  const [ia, ib] = [upward(a), upward(b)];
  const pairs = [];
  for (let i = 0, k = 0; i < ia.length && k < ib.length; ) {
    const d = a[ia[i]] - b[ib[k]];
    if (Math.abs(d) <= 1e-9 * Math.abs(a[ia[i]])) pairs.push([ia[i++], ib[k++]]);
    else if (d < 0) i++;
    else k++;
  }
  return pairs;
}

/**
 * Is any spectrum of `seq` one of `data`, value for value at every axis point
 * the two have in common (at least MIN_SHARED_POINTS)? A cropped, thinned or
 * reversed copy is found; one with a changed digit is not. Both as they are in
 * their files: a gap says nothing, whether the other has a value there or not
 * (a copy may have it filled).
 */
function sharesRow(data, seq) {
  const points = sharedPoints(data.axis, seq.axis);
  if (points.length < MIN_SHARED_POINTS) return false;
  const [d0, s0] = points[0];
  const first = new Map(); // rows by their first common value (those with a gap there: under NaN)
  for (let i = 0; i < data.rows; i++) {
    const value = data.X[i * data.cols + d0];
    if (first.has(value)) first.get(value).push(i);
    else first.set(value, [i]);
  }
  const all = [...Array(data.rows).keys()];
  const same = (k, i) => {
    let both = 0;
    for (const [d, s] of points) {
      const a = data.X[k * data.cols + d];
      const b = seq.X[i * seq.cols + s];
      if (a === b) both++;
      else if (!Number.isNaN(a) && !Number.isNaN(b)) return false;
    }
    return both >= MIN_SHARED_POINTS;
  };
  for (let i = 0; i < seq.rows; i++) {
    const value = seq.X[i * seq.cols + s0];
    const rows = Number.isNaN(value) ? all : [...(first.get(value) ?? []), ...(first.get(NaN) ?? [])];
    if (rows.some((k) => same(k, i))) return true;
  }
  return false;
}

/** Why a saved analysis from before a correction of the engine gives other numbers: { reason, corrected: it is that for certain }, or {}. */
function changeSince(saved, { preprocess, recipe = null }) {
  const reason = beforeCorrection(saved.savedAt, saved.app?.build) ? changedNumbers(preprocess, recipe && [...recipe.steps, recipe.model]) : "";
  return reason ? { reason, corrected: reason === NOISE_REMOVED } : {};
}

/** The columns of the main page's list (columns-card.js), for an analysis that says what they are or was saved blind. */
async function columnList(name) {
  try {
    return await import("./columns-card.js");
  } catch (error) {
    throw fail(`What ${name} says of the columns of its spectra cannot be used: a part of this view could not be loaded (${error?.message ?? error}). Reload the view while online.`);
  }
}

/**
 * The reading options of what a saved analysis says of its columns (feature
 * "column-choice"): the reference values and the batches by their headers, and
 * nothing else is read. This view uses no classes and no sample information,
 * and other reference values may be test results.
 */
const readingOf = ({ response, group, classes, samples, other, leftOut }) => {
  const ignore = [...new Set([...(classes === null ? [] : [classes]), ...samples, ...other, ...leftOut])];
  return { ...(response === null ? {} : { response }), ...(group === null ? {} : { group }), ...(ignore.length ? { ignore } : {}) };
};

/**
 * The spectra of a saved analysis as the main page has them: gaps filled at
 * opening ("filled-gaps") are filled again, and must be those of the file.
 * { study (complete), inFile (with its gaps, on the same axis), gaps (null without) }.
 */
async function openedAsSaved(saved, study, fileName, what) {
  const gaps = spectraGaps(study);
  const why = gapsDiffer(saved, gapsRecord(gaps), what, "this view");
  if (why) throw fail(`${fileName}: ${why}.`);
  if (!gaps) return { study, inFile: study, gaps };
  const { axis, cols } = study;
  const inFile = gaps.ends[0] || gaps.ends[1] ? study.window(axis[gaps.ends[0]], axis[cols - 1 - gaps.ends[1]]) : study;
  return { study: gaps.count ? await filledAlong(inFile) : inFile, inFile, gaps };
}

async function fitOrCached(spec) {
  const key = JSON.stringify({ ...spec, files: spec.files ? keyOf(spec.files) : null, analysis: spec.analysis ? keyOf([spec.analysis]) : null });
  if (calibrations.has(key)) return calibrations.get(key);
  let settings;
  let saved = null;
  let study;
  let read = null;
  let columns = null; // columns-card.js, when it is needed
  if (spec.source === "analysis") {
    if (!spec.analysis) throw fail("Pick a saved analysis (a .json file from Save analysis in the main page).");
    if (spec.analysis.size > 20e6) throw fail(`${spec.analysis.name} is too large for a saved analysis.`);
    try {
      saved = JSON.parse(await spec.analysis.text());
    } catch {
      throw fail(`${spec.analysis.name} is not a saved analysis (not JSON).`);
    }
    settings = analysisSettings(saved, spec.analysis.name);
    const { name } = spec.analysis;
    const choice = Array.isArray(saved.requires) && saved.requires.includes("column-choice");
    const blind = saved.blind?.blind === true && saved.blind?.revealed !== true;
    if (choice || saved.read !== undefined) columns = await columnList(name);
    const why = columns?.choiceProblem(saved, "this view");
    if (why) throw fail(`${name}: ${why}.`);
    const b = await loadBeer();
    if (saved.study?.sha256 === b.source.sha256) {
      study = b;
    } else {
      if (!spec.files?.length) {
        throw fail(`${spec.analysis.name} was made from ${saved.study?.name ?? "other spectra"}; pick ${Array.isArray(saved.study?.files) && saved.study.files.length > 1 ? `those ${saved.study.files.length} files` : "that file"} as well (the spectra stay on this device).`, "NEED_STUDY");
      }
      const those = (digest) => {
        if (digest !== saved.study?.sha256) throw fail(`The spectra picked are not the ones ${name} was made from (${saved.study?.name ?? "?"}): their SHA-256 differs.`);
      };
      const group = settings.batches?.group ?? null;
      if (blind) columns ??= await columnList(name);
      read = await readFiles(spec.files, { reading: choice ? readingOf(saved.read) : group === null ? null : { group }, those, side: blind });
      those(read.digest); // (what was read before is asked too)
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
  const studyKey = study === beer ? "beer" : studyKeyOf(read);
  if (blindSplits.has(studyKey)) return { studyKey, studyName: saved?.study?.name ?? read?.what ?? "beer" }; // (refused by calibrate, before anything is fitted)
  const opened = saved ? await openedAsSaved(saved, study, spec.analysis.name, read?.what ?? "beer") : { study, inFile: study, gaps: null };
  // A recipe whose first step fills gaps gets them as they are in the file, as in the main page.
  const takesGaps = settings.recipe !== undefined && planOf({ steps: [...settings.recipe.steps, settings.recipe.model] }, "fit").missing;
  const fillsItself = Boolean(opened.gaps?.count) && takesGaps;
  const inFile = windowed(opened.inFile, settings.from, settings.to);
  const data = fillsItself ? inFile : windowed(opened.study, settings.from, settings.to);
  const all = data.role("calibration");
  // Unknown ids among the excluded are ignored and named, as the workbench does.
  const ignoredExclusions = settings.excluded.filter((id) => !all.ids.includes(id));
  const out = new Set(settings.excluded.filter((id) => all.ids.includes(id)));
  let cal = out.size ? all.select(all.ids.filter((id) => !out.has(id))) : all;
  if (!Array.from(cal.y).some(Number.isFinite)) throw fail("The calibration spectra have no reference values.");
  const ranges = keptRanges(Array.from(data.axis), settings.excludedRanges);
  // The steps of a recipe have their own choice of variables, and none are left out beside them.
  const { recipe = null } = settings;
  if (recipe && ranges) throw fail(`${spec.analysis.name} leaves out variables beside the steps of its recipe; open it in the main page to see why.`);
  const calls = recipe ? recipe.steps : preprocessCalls(settings.preprocess, ranges);
  const steps = () => (recipe ? structuredClone(recipe.steps) : calls.map(({ fn, options }) => (options ? pw[fn](structuredClone(options)) : pw[fn]())));
  const modelStep = (lv) => (recipe ? { ...recipe.model, components: lv } : settings.model === "pcr" ? pw.pcr({ components: lv, scale: false, fitIntercept: true }) : pw.pls({ components: lv, scale: false }));
  const batches = settings.batches;
  // The batches with rows on both sides of the folds `ids`, by the labels saved.
  const batchLabels = batches && cal.ids.map((id) => (Object.hasOwn(batches.labels, id) ? String(batches.labels[id]) : id));
  // A step of a recipe that reads the batch of every row gets the saved ones, wherever they came from (a column of the file, or given in the main page).
  const reader = recipe ? recipe.steps.findIndex((step) => declared(step).rows.length > 0) : -1;
  const batchStep = reader < 0 ? null : `Step ${reader + 1} (${recipe.steps[reader].op}) of the recipe ${recipe.name}`;
  let givenBatches = null; // the labels, when the file read here does not have them: the code writes them
  if (batchStep) {
    const without = batches ? cal.ids.filter((id) => typeof batches.labels[id] !== "string" || !Object.hasOwn(batches.labels, id)) : cal.ids;
    if (without.length) throw fail(`${batchStep} needs the batch of every calibration sample, and ${spec.analysis.name} names none for ${without.slice(0, 5).join(", ")}${without.length > 5 ? ` and ${without.length - 5} more` : ""}.`);
    if (cal.groupName !== batches.name || JSON.stringify(cal.groups) !== JSON.stringify(batchLabels)) { // (a step can name the batches it reads)
      givenBatches = batchLabels;
      cal = new pw.Dataset({ ...cal, groups: batchLabels, groupName: batches.name });
    }
  }
  const dividedBy = (ids) => (new Set(batchLabels).size > 1 ? leakedBatches(ids, batchLabels).length : 0);
  if (batches?.whole) {
    if (batches.foldIds.length !== cal.rows) throw fail(`${spec.analysis.name} holds the folds of ${batches.foldIds.length} calibration rows, and ${cal.rows} are in the model here.`);
    if (dividedBy(batches.foldIds)) throw fail(`${spec.analysis.name} says that its folds keep batches whole, but they do not; open it in the main page to see why.`);
  }
  const cvOptions = batches?.whole ? { foldIds: batches.foldIds } : cvOf(settings.cvMethod, settings.folds, settings.seed);
  let lv = settings.lv;
  let curve = null;
  const crossValidated = settings.cvMethod !== "none";
  if (lv === "auto" && !crossValidated) throw fail("Without cross-validation there is no RMSECV to choose the number of components by: choose Components, or a cross-validation.", "INVALID_OPTION");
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
  const said = inWords(recipe);
  const cv = crossValidated ? await pw.crossValidate(template, cal, cvOptions).catch(said) : null;
  // A design that divides batches needs the reason the main page asked for.
  const divided = batches && !batches.whole ? dividedBy(Array.from(cv.foldIds)) : 0;
  if (divided && !batches.reason) throw fail(`${spec.analysis.name} splits batches across folds and gives no reason; open it in the main page to see why.`);
  const fitted = await template.fit(cal).catch(said);
  try {
    // The charts' reference: the cross-validated residuals, or without them the fit's (narrower: the charts alarm sooner).
    const residuals = Array.from((cv ? cv.predictions : await fitted.predict(cal)).values, (p, i) => p - cal.y[i]);
    let reproduction = null;
    if (saved) { // (a saved analysis always has a cross-validation)
      const kept = saved.results?.outOfFoldPredictions;
      const values = Array.from(cv.predictions.values);
      const numbers = Array.isArray(kept) && kept.every((v) => typeof v === "number" && Number.isFinite(v));
      const comparable = numbers && kept.length === values.length;
      const diff = comparable ? greatest(values.map((v, i) => Math.abs(v - kept[i]))) : NaN;
      reproduction = {
        comparable,
        why: comparable ? null : !Array.isArray(kept) ? "it holds no cross-validated predictions" : !numbers ? "its cross-validated predictions are not all numbers" : `it holds ${kept.length} cross-validated predictions for ${values.length} rows here`,
        savedRows: Array.isArray(kept) ? kept.length : 0,
        rows: values.length,
        maxDifference: diff,
        reproduces: comparable && diff <= 1e-9,
        ...(comparable && diff > 1e-9 ? changeSince(saved, settings) : {}),
        rmsecvSaved: saved.results?.rmsecv ?? null,
      };
    }
    const yMean = cal.y.reduce((t, v) => t + v, 0) / cal.rows;
    const calibration = {
      // (The labels stay here: nothing shown needs them.)
      settings: { ...settings, ...(batches ? { batches: { name: batches.name, whole: batches.whole, foldIds: batches.foldIds, divided } } : {}), lv, auto: settings.lv === "auto", excluded: [...out] },
      ignoredExclusions,
      fitted,
      cal,
      rmsecv: cv?.rmse ?? null,
      rmsec: cv ? null : Math.sqrt(residuals.reduce((t, e) => t + e * e, 0) / residuals.length),
      curve: curve ? list(curve.rmsecv) : null,
      numFolds: cv?.numFolds ?? null,
      residuals,
      residualSource: cv ? "cv" : "fit",
      studyKey,
      studyName: saved?.study?.name ?? read?.what ?? "beer", // (no file read: beer)
      // Every row of the study (its test rows too) on the model's window: new spectra are looked up among them (see studiesOf).
      // As they are in the file: a gap filled here has another value in a copy (sharesRow).
      studyData: inFile,
      calInFile: inFile.select(cal.ids),
      savedBlind: saved ? saved.blind?.blind === true && saved.blind?.revealed !== true : false,
      // Whether this browser has a record of the study that the analysis is of: with these columns, not with others (asked for each chart).
      inRecords: () => recorded.has(read?.side ? columns.savedKey(saved, studyKey, read.side, (key) => recorded.has(key), plainNotes[studyKey] ?? null) : studyKey),
      columns: saved?.read ? { response: saved.read.response, group: saved.read.group } : null,
      gaps: opened.gaps && { ends: opened.gaps.ends, count: opened.gaps.count, by: fillsItself ? "model" : "line", from: opened.study.axis[0], to: opened.study.axis[opened.study.cols - 1], words: gapWords({ ...opened.gaps, nowhere: [] }, { rows: study.rows, unit: study.axisUnit })[fillsItself ? "own" : "filled"] },
      yMean,
      yMin: least(cal.y),
      yMax: greatest(cal.y),
      reproduction,
      read,
      axis: [cal.axis[0], cal.axis[cal.cols - 1]],
      stepsCode: calls,
      // (Some steps read batches only when they are fitted.)
      takesGaps,
      batchStep: batchStep && declared(recipe.steps[reader]).rows.some(({ at }) => at !== "fit") ? batchStep : null,
      givenBatches,
      analysisName: spec.analysis?.name ?? null,
      savedVersion: saved?.version ?? null,
      warnings: [...(cv?.warnings ?? []), ...(fitted.warnings ?? [])].map(recipe ? plainWords : String),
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
    rmsec: c.rmsec,
    residualSource: c.residualSource,
    studyKey: c.studyKey,
    beerRows: c.beerRows,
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
    columns: c.columns,
    gaps: c.gaps,
    analysisName: c.analysisName,
    savedVersion: c.savedVersion,
    plan: c.read?.plan ?? null,
    preprocessText: c.settings.recipe ? `the steps of the recipe ${c.settings.recipe.name} (${c.settings.recipe.steps.map(({ op }) => (op === "snv" ? "SNV" : op)).join(", ") || "none"})` : describePreprocess(c.settings.preprocess),
    stepsCode: c.stepsCode,
    givenBatches: c.givenBatches,
    noChart: noChartOn(c),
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

const some = (ids) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}`;

/** What the API refuses is thrown on: with the steps of a recipe in words of the page. */
const inWords = (recipe) => (error) => {
  throw recipe ? fail(plainWords(error)) : error;
};

/** Why new spectra cannot be charted on this calibration (diagnostics() refuses its model), in words; null when they can. */
function noChartOn({ settings: { recipe } }) {
  if (recipe?.model.op !== "pcr" || recipe.model.fitIntercept) return null;
  return `New spectra cannot be charted on it: the PCR of the recipe ${recipe.name} has no intercept, so its scores are not centred, and there are no limits for T² and Q to check a new spectrum against.`;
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
  if (noChartOn(c)) throw fail(noChartOn(c));
  const read = await sequenceOf(job.sequence, job);
  const { dataset, order: used } = ordered(read, job.order, "none");
  const placed = sequenceOrder(read, dataset, used);
  // Spectra with gaps, for a calibration whose gaps were filled: filled in the same way, over the same points, before the window
  // is cut; `asRead` has them still. A model whose first step fills them gets them so.
  const inside = c.gaps ? placed.dataset.window(c.gaps.from, c.gaps.to) : placed.dataset;
  const asRead = windowed(inside, c.settings.from, c.settings.to);
  const gaps = gapsOfNew(asRead);
  if (gaps && !c.takesGaps && !c.gaps?.count) {
    throw fail(`${read.what} has ${gaps.count} point${gaps.count > 1 ? "s" : ""} without a value (gaps) in ${gaps.spectra} ${gaps.spectra > 1 ? "spectra" : "spectrum"} (${some(asRead.ids.filter((_, i) => gaps.rows[i]))}). They are filled only for a model whose calibration had its gaps filled in the main page.`, "NON_FINITE");
  }
  if (gaps) {
    const empty = asRead.ids.filter((_, i) => gaps.rows[i] === asRead.cols);
    if (empty.length) throw fail(`${some(empty)} ${empty.length > 1 ? "have no values in their spectra" : "has no value in its spectrum"} where the model needs them.`, "NON_FINITE");
  }
  const seq = gaps && !c.takesGaps ? windowed(await filledAlong(inside), c.settings.from, c.settings.to) : asRead;
  if (!sameAxis(seq.axis, c.cal.axis)) {
    throw fail(
      `The sequence's spectra are not on the calibration's axis: the model uses ${c.cal.cols} points from ${c.cal.axis[0]} to ${c.cal.axis[c.cal.cols - 1]}; the sequence's window has ${seq.cols} from ${seq.axis[0]} to ${seq.axis[seq.cols - 1]}. Spectra are never resampled.`,
      "AXIS_MISMATCH",
    );
  }
  if (c.batchStep && !seq.groups) throw fail(`${c.batchStep} needs the batch of every new spectrum too, and ${read.what} has none. Open them as a table with a column of batches.`);
  const units = [seq.axisUnit, c.cal.axisUnit].map((u) => (u ?? "").trim());
  if (units[0] && units[1] && units[0].toLowerCase() !== units[1].toLowerCase()) {
    throw fail(`The sequence's axis is in ${units[0]}; the calibration's in ${units[1]}.`, "AXIS_MISMATCH");
  }
  // Blind: the references leave this function only as "there are some"; nothing below is computed from them.
  const studies = studiesOf(read, asRead, c);
  const hiddenBy = studies.some((key) => hidden.has(key) || (key === c.studyKey && c.savedBlind && !c.inRecords())) ? "workbench" : job.blind ? "view" : null;
  const given = Array.from(seq.y).some(Number.isFinite);
  const blind = hiddenBy !== null && given;
  if (hiddenBy !== null && read.order && !read.order.ordering) refuseOrderColumn(read.order.header);
  const references = blind ? new Array(seq.rows).fill(NaN) : Array.from(seq.y);
  const said = inWords(c.settings.recipe);
  const predictions = Array.from((await c.fitted.predict(seq).catch(said)).values);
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
  const d = await c.fitted.diagnostics(seq, { confidence: job.confidence }).catch(said);
  const own = await c.fitted.diagnostics(null, { confidence: job.confidence }); // the calibration rows, for the T² against Q plot
  const rule = ["ewma", "cusum"].includes(job.flagChart) ? job.flagChart : "none";
  const checks = checkRows({ predictions, t2: d.rows.map((r) => r.t2), q: d.rows.map((r) => r.q), limitT2: d.limits.t2, limitQ: d.limits.q, range: rangeOf(c.cal.y), rule, chart: charted?.chart ?? null });
  return {
    kind: "chart",
    calibration: calibrationOut(c),
    sequence: { ...summary(read, job.order), what: read.what },
    order: used,
    orderKind: placed.kind,
    orderLabel: placed.label,
    orderX: placed.x,
    orderText: placed.text,
    sourceRows: placed.rows,
    ids: seq.ids,
    predictions: list(predictions),
    references: list(references),
    residuals: predictions.map((p, i) => (Number.isFinite(p - references[i]) ? p - references[i] : null)),
    withReferences,
    blind,
    hiddenBy: blind ? hiddenBy : null,
    studies,
    gaps: gaps && { ...gaps, by: c.takesGaps ? "model" : "line" },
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
      calibration: { ids: own.rows.map((r) => r.id), t2: list(own.rows.map((r) => r.t2)), q: list(own.rows.map((r) => r.q)) },
    },
    checks,
    statistics: await accuracy(references, predictions),
  };
}

// ---- predict new spectra: which predictions to trust (patworks.app.Predict)

/** The new spectra of a job: a CSV's order and reference columns are those chosen, or looked for (see readFiles). */
function sequenceOf(spec, { orderColumn, referenceColumn, blind }) {
  return source(spec, { sequence: { column: orderColumn, reference: referenceColumn, blind } });
}

const refuseOrderColumn = (header) => {
  throw fail(`The references are hidden (blind), and "${header}" could be them: while they are, only a column headed time, date, order, sequence or acquired can order the spectra.`, "BLIND");
};

/**
 * The spectra in the order the chart runs over, and where each is drawn: by
 * the CSV's order column (equal values in file order; dates in hours from the
 * first), by the files' time stamps (hours from the first), or 1, 2, 3, ...
 */
function sequenceOrder(read, dataset, used) {
  const hours = (ms) => {
    const first = ms.reduce((a, b) => Math.min(a, b), Infinity);
    return ms.map((v) => (v - first) / 3600000);
  };
  const LABEL = "Time (h from the first sample)";
  if (read.order) {
    const { values, text, kind, header } = read.order;
    const positions = [...dataset.ids.keys()].sort((a, b) => values[a] - values[b] || a - b);
    const sorted = positions.map((i) => values[i]);
    return {
      dataset: dataset.take(positions),
      kind: "column",
      label: kind === "time" ? LABEL : header,
      x: kind === "time" ? hours(sorted) : sorted,
      text: positions.map((i) => (kind === "time" ? text[i] : String(values[i]))),
      rows: positions.map((i) => i + 1),
    };
  }
  const rows = dataset.sourceRows.map((r) => r + 1);
  if (used === "time") {
    const stamps = dataset.sourceRows.map((r) => stampOf(dataset, r));
    return { dataset, kind: "time", label: LABEL, x: hours(stamps), text: stamps.map((t) => new Date(t).toISOString().replace("T", " ").replace(/(\.000)?Z$/, "")), rows };
  }
  return { dataset, kind: "row", label: "check", x: dataset.ids.map((_, i) => i + 1), text: null, rows };
}

/**
 * The workbench's studies the new spectra belong to: the file's own (by its
 * SHA-256), and the calibration's or beer when any of the spectra is, value
 * for value, one of that study's (its test rows opened from another file).
 */
function studiesOf(read, seq, c) {
  const keys = new Set([studyKeyOf(read)]);
  if (sharesRow(c.studyData, seq)) keys.add(c.studyKey);
  if (c.studyKey !== "beer" && sharesRow(beer, seq)) keys.add("beer"); // (loaded by calibrate)
  keys.delete(null);
  return [...keys];
}

/** The range of the calibration's reference values, [NaN, NaN] when it has none. */
function rangeOf(y) {
  const known = Array.from(y).filter(Number.isFinite);
  return known.length ? [known.reduce((a, b) => Math.min(a, b)), known.reduce((a, b) => Math.max(a, b))] : [NaN, NaN];
}

/** C's %.3g, as the reasons in PATworks are written. */
function threeDigits(v) {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? "NaN" : v < 0 ? "-Inf" : "Inf";
  if (v === 0) return "0";
  const [mantissa, exponent] = v.toExponential(2).split("e");
  const e = Number(exponent);
  const trim = (text) => (text.includes(".") ? text.replace(/\.?0+$/, "") : text);
  return e < -4 || e >= 3 ? `${trim(mantissa)}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}` : trim(v.toFixed(Math.max(0, 2 - e)));
}

/**
 * The checks of each new row, as patworks.app.Predict makes them: T² and Q
 * strictly above their limits, a prediction strictly outside the range of the
 * calibration references, and an alarm of the chart chosen. A limit that is
 * not a number flags nothing, and `skipped` says the check did not run.
 */
function checkRows({ predictions, t2, q, limitT2, limitQ, range, rule, chart }) {
  const alarm = rule === "none" || !chart ? predictions.map(() => false) : chart[`${rule}Alarm`].map(Boolean);
  const flags = {
    t2: t2.map((v) => v > limitT2),
    q: q.map((v) => v > limitQ),
    range: predictions.map((p) => p < range[0] || p > range[1]),
    chart: alarm,
  };
  const flagged = predictions.map((_, i) => flags.t2[i] || flags.q[i] || flags.range[i] || flags.chart[i]);
  const reasons = predictions.map((p, i) =>
    [
      flags.t2[i] ? `T² ${threeDigits(t2[i])} > ${threeDigits(limitT2)}` : "",
      flags.q[i] ? `Q ${threeDigits(q[i])} > ${threeDigits(limitQ)}` : "",
      flags.range[i] ? `prediction ${threeDigits(p)} outside the calibration range ${threeDigits(range[0])} to ${threeDigits(range[1])}` : "",
      flags.chart[i] ? `${rule.toUpperCase()} alarm` : "",
    ]
      .filter(Boolean)
      .join("; "),
  );
  const skipped = [];
  if (!Number.isFinite(limitT2)) skipped.push("t2");
  if (!Number.isFinite(limitQ)) skipped.push("q");
  if (!Number.isFinite(range[0])) skipped.push("range");
  if (rule !== "none" && !chart) skipped.push("chart");
  return { rule, range: list(range), flags, flagged, reasons, skipped, count: flagged.filter(Boolean).length };
}

/** pw.regressionStatistics of the rows with a reference; null with fewer than two. */
async function accuracy(references, predictions) {
  const known = references.flatMap((r, i) => (Number.isFinite(r) ? [i] : []));
  if (known.length < 2) return null;
  const { summary: rows } = await pw.regressionStatistics(
    known.map((i) => references[i]),
    known.map((i) => predictions[i]),
    { cohorts: known.map(() => "New") },
  );
  return rows[0];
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
  if (!job.sequence) return { kind: "open", summary: summary(await source(job.source, { needTable: false }), job.order) };
  const read = await sequenceOf(job.source, job);
  if ((job.blind || hidden.has(studyKeyOf(read))) && read.order && !read.order.ordering) refuseOrderColumn(read.order.header);
  return { kind: "open", summary: summary(read, job.order) };
}

/**
 * The message of an error that quotes a table's cell, without the cell, or
 * null for any other error. Whose references a table holds is not known when
 * it cannot be read, so no such cell is quoted while anything is hidden.
 */
function withoutCell(error) {
  const { line, column } = error?.details ?? {};
  if (error?.code !== "INVALID_NUMBER" || line === undefined || column === undefined) return null;
  const where = `Line ${line}, column "${column}": `;
  const at = error.message.indexOf(where);
  const end = error.message.lastIndexOf('" is not a number');
  const [before, after] = at < 0 || end < 0 ? [where, "."] : [error.message.slice(0, at) + where, error.message.slice(end + '" is not a number'.length)];
  return `${before}the cell is not a number (not quoted: references are hidden)${after}`;
}

const JOBS = { open, blend, replay, calibration: fitCalibration, chart: controlChart, batch: batchMonitor };

self.onmessage = async ({ data }) => {
  const post = (message) => self.postMessage({ ...message, seq: data.seq });
  try {
    await ready;
    const run = JOBS[data.job?.kind];
    if (!run) throw new Error(`Unknown job ${data.job?.kind}.`);
    hidden = new Set(data.blind?.hidden ?? []);
    recorded = new Set(data.blind?.recorded ?? []);
    blindSplits = new Set(data.blind?.splits ?? []);
    plainNotes = data.blind?.plain ?? {};
    const out = await run(data.job, post);
    post({ type: "result", out });
  } catch (error) {
    // While anything is hidden the cell stays in the worker; otherwise the page also gets the words to use once something is.
    const unquoted = withoutCell(error);
    const blind = unquoted !== null && (Boolean(data.job?.blind) || hidden.size > 0);
    post({ type: "error", message: blind ? unquoted : (error?.message ?? String(error)), unquoted: blind ? null : unquoted, code: error?.code ?? null, columns: error?.columns ?? null, order: error?.order });
  }
};
ready.then(
  () => self.postMessage({ type: "ready" }),
  (error) => self.postMessage({ type: "load-failed", message: error?.message ?? String(error) }),
);

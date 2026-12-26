// The dialog "What are these columns?": which column of a spectra file or of a
// reference table holds the reference values, which the batches, and what the
// others are. The page loads it when a file leaves that open, for the button
// "Columns…", and for a saved analysis made with columns chosen. It asks, reads
// the file with the answer (host.read, the readers of patworks.js) and gives
// back the dataset, the key of the study and what a saved file says of it.
//
// The same file with another column of reference values or classes is another
// study, with logs of its own: its key gets `~read-` and 16 digits of their
// SHA-256 (keyFor says when it does not). While one of these studies hides its
// test set, all open hidden (app.js, switchStudy), and a column that holds what
// is hidden cannot be made one that the page shows (guarded).
//
// What the page shows of the columns afterwards comes from here too (columnsOf).

import { columnsToChoose, freeName, isMissing, nameAndUnit, sampleColumns } from "./csv.js";
import { baseKeyOf, fileKeyOf, hexOf, sha256Sync } from "./log-entries.js";
import { entryLabel, entryText, isMissing as isNone } from "./sample-table.js";

/** More columns beside the spectra than this are refused, as before there was this list. */
const MOST = 60;
const USES = { reference: "Reference values", batches: "Batches", classes: "Classes", sample: "Sample information", other: "Other reference values", out: "Leave out" };
/** The uses that one column at most can have, and what the column that had it before becomes. */
const ONCE = { reference: ["other", "out"], batches: ["sample", "out"], classes: ["sample", "out"] };
/** Headers of numbers that say something about a sample, but not what it contains. */
const ABOUT = /(^|[\s_.-])(temp|temperature|time|date|replicate|rep|order|operator|site|instrument)([\s_.-]|$)/i;
/** "BatchID" and the like: batches, unless another column is headed as the batches (app.js has the same, batchLikeResponse). */
const BATCH_LIKE = /^(batch|lot|run|group)[\s_.-]*(id|no|nr|num|number|code|name|#)\.?$/i;

const quoted = (name) => `"${name}"`;
const listed = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const some = (ids) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}`;
/** Headers for a line of text: five of them, and how many more. */
const headers = (names) => listed([...names.slice(0, 5).map(quoted), ...(names.length > 5 ? [`${names.length - 5} more`] : [])]);
const place = () => (document.documentElement.dataset.view === "stages" ? "Columns… in stage 1 Data" : "Columns…");

// ---------------------------------------------------------------- what the readers take a column for

const isNumber = (column) => column.values === "number";
/** Whether the readers can take a column as reference values: all its entries are numbers, or missing. */
const holdsNumbers = (column) => isNumber(column) || column.values === "counter";

const MEASURED = /^[<>≤≥≈~]?\s*[-+−]?\d+([.,]\d+)?(e[-+]?\d+)?\s*%?$/i;
const written = new WeakMap();
/**
 * Whether a column with text in it holds measured results all the same, some of them written as "<0.1", "n.d." or "12 %": half its
 * entries or more are a number, or a limit, and none is a code such as 007. It cannot be the reference; it can hold test results.
 */
function measured(column) {
  if (column.values !== "mixed" && column.values !== "text") return false;
  if (!written.has(column)) {
    const cells = column.cells.filter((cell) => !isMissing(cell));
    written.set(column, 2 * cells.filter((cell) => MEASURED.test(cell)).length >= cells.length && !cells.some((cell) => /^0\d/.test(cell)));
  }
  return written.get(column);
}

/** A column of numbers whose header does not say what it is: reference values, for all that the page can tell. */
const unexplained = (column) => (isNumber(column) || measured(column)) && column.use === "other" && !column.ordering && !ABOUT.test(nameAndUnit(column.header).name);

/**
 * The columns that the readers (csv.js, readRows and readReferenceTable) take
 * as reference values, batches and classes when these are named:
 * { response, group, classes } (null: none); null when they cannot tell.
 */
export function resolved(columns, { response, classes, group, samples = [], ignore = [] }) {
  const free = columns.filter(({ header }) => !samples.includes(header) && !ignore.includes(header));
  const groups = free.filter(({ use, header }) => use === "group" && header !== response && header !== classes);
  if (group === undefined && groups.length > 1) return null;
  const batches = group ?? groups[0]?.header ?? null;
  const rest = free.filter((column) => column.header !== batches && column.header !== classes && !groups.includes(column));
  const named = rest.filter(({ use, header }) => use === "class" && header !== response);
  if (response !== undefined) return { response, group: batches, classes: classes ?? (named.length === 1 ? named[0].header : null) };
  if (rest.length > 1 && !(classes === undefined && rest.length === 2 && named.length === 1)) return null;
  const labels = classes === undefined && (rest.length === 2 || (rest.length === 1 && named.length === 1 && !holdsNumbers(rest[0]))) ? named[0] : undefined;
  const values = rest.find((column) => column !== labels);
  if (values?.values === "counter") return null; // (refused unless it is named)
  return { response: values?.header ?? null, group: batches, classes: classes ?? labels?.header ?? null };
}

const NAMED = [[], ["group"], ["response"], ["classes"], ["group", "response"], ["group", "classes"], ["response", "classes"], ["group", "response", "classes"]];
/**
 * The options that make a reader read a file as chosen: as few as do, since
 * they stand in the generated script. `all`: every one of them.
 */
export function optionsFor(columns, choice, all = false) {
  const { response, group, classes, samples } = choice;
  const given = { group, response, classes };
  const unused = [...new Set([...choice.other, ...choice.leftOut])];
  const headed = unused.filter((header) => columns.some((column) => column.header === header && column.use !== "other"));
  const kept = samples.length ? { samples } : {};
  for (const ignore of all ? [unused] : [[], headed, unused]) {
    for (const names of all ? [NAMED[7]] : NAMED) {
      if (names.some((name) => given[name] === null) && !all) continue;
      const options = { ...Object.fromEntries(names.filter((name) => given[name] !== null).map((name) => [name, given[name]])), ...kept, ...(ignore.length ? { ignore } : {}) };
      const got = resolved(columns, options);
      if (all || (got && got.response === response && got.group === group && got.classes === classes)) return options;
    }
  }
  return optionsFor(columns, choice, true);
}

// ---------------------------------------------------------------- the key of a reading

/** The key of the file read with these columns of reference values and classes. */
const readKey = (file, { response, classes }) => `${file}~read-${hexOf(sha256Sync(new TextEncoder().encode(JSON.stringify([response, classes])))).slice(0, 16)}`;
const alike = (a, b) => a.response === b.response && a.classes === b.classes;

// What the choices of a file leave behind, beside its records: `plain`, the columns of the study under the file's own key where
// the file does not say them, and `references`, every column taken as reference values or classes, or left out though it could
// hold some. In memory too, for a browser that stores nothing.
const notes = new Map();
const noteKey = (file) => `patworks-online:${file}:columns:v1`;
const isHeader = (value) => value === null || typeof value === "string";
export function noteOf(file) {
  let note = null;
  try {
    note = JSON.parse(localStorage.getItem(noteKey(file)));
  } catch {
    // no storage, or not ours
  }
  if (!note || typeof note !== "object" || !Array.isArray(note.references)) note = notes.get(file) ?? null;
  if (!note) return null;
  const { plain } = note;
  return { plain: plain && isHeader(plain.response) && isHeader(plain.classes) ? { response: plain.response, classes: plain.classes } : null, references: note.references.filter((name) => typeof name === "string") };
}
function keepNote(file, note) {
  notes.set(file, note);
  try {
    localStorage.setItem(noteKey(file), JSON.stringify(note));
  } catch {
    // for this page only
  }
}

/**
 * Whose study stands under the file's own key: what the file says without a
 * choice, or its only column of numbers (then the page asked for the batches),
 * or, where two columns could be either, what was chosen first. null: no one's yet.
 */
function plainOf(file, columns, note = noteOf(file)) {
  const natural = resolved(columns, {});
  if (natural) return natural;
  const numbers = columns.filter((column) => isNumber(column) && column.use === "other");
  const classed = columns.filter((column) => column.use === "class");
  if (numbers.length === 1) return { response: numbers[0].header, classes: classed.length === 1 ? classed[0].header : null };
  return note?.plain ?? null;
}

/** The key of the study `choice` makes, and whose the file's own key is then. */
function keyFor(file, columns, choice, options, hasRecord, note) {
  const own = readKey(file, choice);
  let plain = plainOf(file, columns, note);
  // The answer that the page took before it had this list (only the batches named) had the file's own key: its log is found again.
  if (!plain && Object.keys(options).every((name) => name === "group") && !hasRecord(own)) plain = { response: choice.response, classes: choice.classes };
  return { key: plain && alike(plain, choice) ? file : own, plain };
}

/**
 * The key of the study that a saved analysis is of, among the records of this
 * browser: for the worker of the Monitoring view, which reads no storage
 * itself. `note`: what noteOf() finds there, or null.
 */
export function savedKey({ read, batches }, file, columns, hasRecord, note) {
  const group = batches?.readOptions?.group;
  const options = group === undefined ? {} : { group };
  const choice = read ?? resolved(columns, options);
  return choice ? keyFor(file, columns, choice, read ? { response: read.response } : options, hasRecord, note).key : file;
}

/**
 * The columns that hold what is hidden, while a study of this file hides its
 * test results: `sure`, reference values or classes of such a study, or taken
 * as such before (`labels`: as classes); `unsure`, the columns of
 * numbers that it may be, where no note says it (a study from before the list).
 */
const pairs = new Map();
function pairOf(file, columns, base) {
  if (!pairs.has(base)) {
    const each = [null, ...columns.map(({ header }) => header)];
    let pair = null;
    for (const response of each) for (const classes of each) if (!pair && readKey(file, { response, classes }) === base) pair = { response, classes };
    pairs.set(base, pair);
  }
  return pairs.get(base);
}
function guarded(file, columns, hiddenKeys) {
  const keys = hiddenKeys();
  const guard = { hidden: keys.length > 0, sure: new Set(), labels: new Set(), unsure: new Set() };
  if (!guard.hidden) return guard;
  const note = noteOf(file);
  for (const name of note?.references ?? []) guard.sure.add(name);
  for (const base of new Set(keys.map(baseKeyOf))) {
    const pair = base === file ? plainOf(file, columns) : pairOf(file, columns, base);
    for (const name of [pair?.response, pair?.classes]) if (name) guard.sure.add(name);
    if (pair?.classes) guard.labels.add(pair.classes);
    for (const column of columns) if (!pair ? (holdsNumbers(column) || measured(column)) && column.use === "other" : !note && unexplained(column)) guard.unsure.add(column.header);
  }
  return guard;
}

// ---------------------------------------------------------------- the dialog

/** What each column can be used for, with the use taken unless the person says otherwise. */
function propose(columns, guard) {
  const twice = (column) => columns.filter(({ header }) => header === column.header).length > 1;
  const full = (column) => !column.cells.some(isMissing);
  for (const column of columns) {
    const { values, header, cells } = column;
    column.uses = twice(column) ? ["out"] : values === "empty" ? ["sample", "out"] : Object.keys(USES).filter((use) => use !== "reference" || holdsNumbers(column));
    column.guarded = guard.hidden && (guard.sure.has(header) || guard.unsure.has(header));
    // What it holds stays hidden as reference values and as classes. (A study from before this list may have its batches in it: those
    // repeat, as measured values do not. The names of classes are shown: of results only where they are classes already.)
    const repeats = new Set(cells).size <= cells.length / 2;
    const may = { reference: true, other: true, out: true, batches: !guard.sure.has(header) && repeats, classes: column.use === "class" || (!holdsNumbers(column) && !measured(column) && repeats) || guard.labels.has(header) };
    if (column.guarded) column.uses = column.uses.filter((use) => may[use]);
    column.type = values === "empty" ? "no entries" : values === "mixed" ? "numbers and text" : { number: "numbers", time: "times", text: "text" }[sampleColumns([{ name: "x", cells }], null).samples[0].type];
  }
  const first = (test) => columns.find((column) => test(column) && !twice(column));
  const batches = first((column) => column.use === "group" && full(column)) ?? (columns.some(({ use }) => use === "group") ? undefined : first((column) => BATCH_LIKE.test(column.header) && full(column)));
  const classes = first((column) => column.use === "class");
  const open = columns.filter((column) => column !== batches && column !== classes && unexplained(column));
  const numbers = open.filter(isNumber);
  for (const column of columns) {
    const use = column === batches ? "batches" : column === classes ? "classes" : column.values === "empty" ? "out" : open.includes(column) ? (numbers.length === 1 && isNumber(column) ? "reference" : "other") : "sample";
    column.now = column.uses.includes(use) ? use : column.uses.includes("other") ? "other" : "out";
  }
}
const USE_OF = { response: "reference", group: "batches", classes: "classes", samples: "sample", other: "other", leftOut: "out" };
/** The uses of a choice made before. */
function recall(columns, choice) {
  for (const column of columns) {
    const [name] = Object.entries(choice).find(([, value]) => (Array.isArray(value) ? value.includes(column.header) : value === column.header)) ?? [];
    if (column.uses.includes(USE_OF[name])) column.now = USE_OF[name];
  }
}
const choiceOf = (columns) => {
  const all = (use) => columns.filter((column) => column.now === use).map(({ header }) => header);
  return { response: all("reference")[0] ?? null, group: all("batches")[0] ?? null, classes: all("classes")[0] ?? null, samples: all("sample"), other: all("other"), leftOut: [...new Set(all("out"))] };
};

const noBatch = (header, without) => `${without.length} sample${without.length > 1 ? "s have" : " has"} no ${header} (${some(without)}); every sample needs a batch.`;
/** Why the page cannot open the file with the uses on screen, or "". */
function missing(columns, ids) {
  const batches = columns.find(({ now }) => now === "batches");
  const without = batches ? ids.filter((_, i) => isMissing(batches.cells[i])) : [];
  if (without.length) return noBatch(batches.header, without);
  if (columns.some(({ now }) => now === "reference" || now === "classes")) return "";
  return columns.some(({ uses }) => uses.includes("reference")) ? "Choose which column holds the reference values." : "No column holds numbers alone, so none can hold the reference values. Choose the column of classes, if there is one.";
}

const STYLE = `
#columns-dialog { box-sizing: border-box; width: min(720px, 94vw); max-height: 88vh; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--ink); padding: 16px; font-size: 14px; }
#columns-dialog[open] { display: flex; flex-direction: column; gap: 10px; }
#columns-dialog::backdrop { background: rgba(0, 0, 0, 0.25); }
#columns-dialog h2:focus { outline: none; }
#columns-lines { flex: 1 1 auto; min-height: 60px; overflow-y: auto; overscroll-behavior: contain; border-block: 1px solid var(--border); }
.columns-line { display: grid; grid-template-columns: minmax(0, 1fr) 230px; align-items: center; gap: 4px 12px; min-height: 52px; padding: 4px 2px; }
.columns-line + .columns-line { border-top: 1px solid var(--border); }
.columns-line p { overflow-wrap: anywhere; }
.columns-line select { height: 44px; width: 100%; }
#columns-said { min-height: 4.4em; }
#columns-dialog .ask-actions { margin-top: 0; }
@media (max-width: 800px) { .columns-line { grid-template-columns: minmax(0, 1fr); padding-block: 8px; } }`;

function element(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

// (The errors of the readers that another choice of columns can end; the others are about the file.)
const OF_COLUMNS = new Set(["AMBIGUOUS_RESPONSE", "AMBIGUOUS_GROUP", "INVALID_NUMBER", "MIXED_DECIMALS", "MISSING_CLASS", "UNKNOWN_COLUMN", "INVALID_OPTION", "NO_RESPONSE"]);

/**
 * Ask what the columns are, and read the file so. `host`: the file's `name`
 * (and `where`, the table in it), its `text`, whether that is a `table`, the
 * file's own `key`; `read(options)`, a dataset; `check(dataset)`, why the page
 * cannot use it, or ""; `hiddenKeys()`, the studies of this file that hide
 * their test set; `testIds()`, the samples they hide; `hasRecord(key)`; and `now`, the choice on screen, for
 * "Columns…". Resolves to { cancelled }, { same }, { error } (the reader's, not
 * about columns), or { dataset, key, info, said, keep }; null when there are no
 * columns to choose from, or too many.
 */
export async function chooseColumns(host) {
  const { name, text, table, key: file, now } = host;
  const { ids, roles, columns } = columnsToChoose(text, table);
  if (columns.length < 2 || columns.length > MOST) return null;
  let guard = guarded(file, columns, host.hiddenKeys);
  propose(columns, guard);
  const before = now && (now.choice ?? { ...resolved(columns, {}), samples: [], other: [], leftOut: [] });
  if (before) recall(columns, before);

  const title = element("h2", { id: "columns-title", tabindex: "-1", text: "What are these columns?" });
  const lines = element("div", { id: "columns-lines" });
  const said = element("p", { id: "columns-said", class: "hint", "aria-live": "polite" });
  const open = element("button", { type: "button", id: "columns-open", class: "primary", text: "Open" });
  const cancel = element("button", { type: "button", id: "columns-cancel", text: "Cancel" });
  const dialog = element("dialog", { id: "columns-dialog", "aria-labelledby": "columns-title" }, [
    element("style", { text: STYLE }),
    title,
    element("p", { class: "hint", text: `${name}: say what each column${host.where ? ` of ${host.where}` : " beside the spectra"} holds. A column with results of the test samples belongs under Other reference values: the page hides it while the test results are hidden.${now ? " With other columns the file opens again, with the settings of a new study." : ""}` }),
    lines,
    said,
    element("div", { class: "row ask-actions" }, [open, cancel]),
  ]);

  const examples = (column) => {
    if (guard.hidden && (column.guarded || holdsNumbers(column) || measured(column))) return "hidden (blind)";
    const tests = new Set(guard.hidden ? host.testIds() : []); // (those of a split chosen in the page, too)
    return [...new Set(column.cells.filter((cell, i) => roles[i] !== "test" && !tests.has(ids[i]) && !isMissing(cell)))].slice(0, 3).map((cell) => (cell.length > 40 ? `${cell.slice(0, 40)}…` : cell)).join(", ");
  };
  const tell = (words) => {
    const why = missing(columns, ids);
    open.disabled = why !== "";
    said.textContent = words ?? why;
  };
  const show = () => {
    for (const column of columns) {
      column.select.replaceChildren(...column.uses.map((use) => new Option(USES[use], use)));
      column.select.value = column.now;
      column.about.textContent = [
        `${column.type}${column.values === "counter" ? " that count the rows" : ""}${column.values === "empty" ? "" : `: ${examples(column)}`}`,
        column.guarded ? "It holds test results that are hidden: it can be batches or sample information again once they are shown" : column.uses.length === 1 ? "Two columns have this name: give them different names in the file to use them" : "",
      ].filter(Boolean).join(". ").concat(column.guarded || column.uses.length === 1 ? "." : "");
    }
  };
  columns.forEach((column, j) => {
    column.about = element("p", { class: "hint" });
    column.select = element("select", { "data-column": column.header, "aria-label": `Use of ${column.header}` });
    column.select.addEventListener("change", () => {
      column.now = column.select.value;
      const once = ONCE[column.now];
      if (once) {
        for (const other of columns) {
          if (other === column || other.now !== column.now) continue;
          other.now = once.find((use) => other.uses.includes(use));
          other.select.value = other.now;
        }
      }
      tell();
    });
    lines.append(element("div", { class: "columns-line", "data-line": String(j) }, [element("div", {}, [element("p", {}, [element("b", { text: column.header })]), column.about]), column.select]));
  });
  show();
  tell();
  document.body.append(dialog);

  try {
    return await new Promise((resolve) => {
      cancel.addEventListener("click", () => resolve({ cancelled: true }));
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        resolve({ cancelled: true });
      });
      open.addEventListener("click", async () => {
        open.disabled = true;
        said.textContent = "Reading…";
        await new Promise((done) => setTimeout(done, 30)); // (the words are drawn first)
        if (!dialog.isConnected) return;
        // Hidden since the dialog opened (in another tab): what can be chosen is asked again.
        guard = guarded(file, columns, host.hiddenKeys);
        const chosen = columns.map((column) => column.now);
        propose(columns, guard);
        const barred = columns.filter((column, j) => !column.uses.includes(chosen[j]));
        columns.forEach((column, j) => column.uses.includes(chosen[j]) && (column.now = chosen[j]));
        if (barred.length) {
          show();
          return tell(`The test results of this file are hidden now, so ${headers(barred.map(({ header }) => header))} cannot be used so.`);
        }
        const choice = choiceOf(columns);
        if (before && JSON.stringify(choice) === JSON.stringify(before)) return resolve({ same: true });
        try {
          const { dataset, options } = readAs(columns, choice, host.read);
          const why = host.check(dataset);
          if (why) return tell(`${why.charAt(0).toUpperCase()}${why.slice(1)}`);
          resolve(opened({ ...host, ids }, columns, choice, options, dataset, guard));
        } catch (error) {
          if (!OF_COLUMNS.has(error?.code)) return resolve({ error });
          // (While results are hidden, not in the reader's words: they can hold an entry.)
          tell(guard.hidden ? "The file cannot be read with these columns: the entries of one do not fit its use." : `${error.message}`);
        }
      });
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      title.focus();
    });
  } finally {
    if (dialog.open && typeof dialog.close === "function") dialog.close();
    dialog.remove();
  }
}

/** The dataset read as chosen, and the options that did it. */
function readAs(columns, choice, read) {
  const is = (header, name, unit) => (header === null ? !name : nameAndUnit(header).name === name && nameAndUnit(header).unit === unit);
  const fits = (dataset) => is(choice.response, dataset.responseName, dataset.responseUnit) && (dataset.groupName ?? null) === choice.group && (dataset.className ?? null) === choice.classes;
  for (const all of [false, true]) {
    const options = optionsFor(columns, choice, all);
    const dataset = read(options);
    if (fits(dataset)) return { dataset, options };
  }
  throw new Error("the columns were not read as chosen. Give each a name of its own in the file.");
}

/** The answer for the page. */
function opened(host, columns, choice, options, dataset, guard) {
  const { name, key: file, hasRecord } = host;
  const { key, plain } = keyFor(file, columns, choice, options, hasRecord);
  const { response, group, classes, samples, other, leftOut } = choice;
  // Written into a saved file (`read`) when a page that asked only for the batches would read the file otherwise, or drop a column.
  const kept = key !== file || samples.length > 0 || other.length > 0 || Object.keys(options).some((option) => option !== "group");
  const uses = [
    response !== null ? `${quoted(response)} holds the reference values` : "no column holds reference values",
    group !== null ? `${quoted(group)} the batches` : "",
    classes !== null ? `${quoted(classes)} the classes` : "",
    samples.length ? `sample information: ${headers(samples)}` : "",
    other.length ? `other reference values: ${headers(other)}` : "",
    leftOut.length ? `left out: ${headers(leftOut)}` : "",
  ].filter(Boolean);
  return {
    dataset,
    key,
    said: ` ${capital(uses.join("; "))}.`,
    info: {
      ...(options.group !== undefined ? { readOptions: { group: options.group } } : {}), // (what a saved file says of the batches)
      options,
      columns: { choice, kept, plain, ...columnsOf(host, columns, choice, options, dataset) },
      ...(key === file ? {} : { recordName: `${name} with ${asWords(choice)}` }),
    },
    keep: () => keepNote(file, { plain, references: [...new Set([response, classes, ...other, ...columns.filter((column) => column.now === "out" && unexplained(column)).map(({ header }) => header), ...(guard.hidden ? (noteOf(file)?.references ?? []) : [])].filter((header) => header !== null))] }),
  };
}
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
/** The columns that a study of a file was read with, in words ("" where the file does not tell): `key`, that of the study; `text`, the file, or its `table`. */
export function columnsOfStudy(key, text, table) {
  const [file, base] = [fileKeyOf(key), baseKeyOf(key)];
  const { columns } = columnsToChoose(text, table);
  const choice = base === file ? plainOf(file, columns) : pairOf(file, columns, base);
  return choice ? asWords(choice) : "";
}
const asWords = ({ response, classes }) => listed([...(response !== null ? [`${quoted(response)} as the reference values`] : []), ...(classes !== null ? [`${quoted(classes)} as the classes`] : [])]);

// ---------------------------------------------------------------- the columns in the page

/**
 * What the page asks of the columns of the study on screen, kept in
 * study.info.columns beside the choice: functions, so that whether test results
 * are hidden is read from storage each time (another tab may have hidden them
 * since). Their entries are in this page's memory only: the choice alone is
 * saved, and nothing of this is sent to a worker.
 */
function columnsOf(host, columns, choice, options, dataset) {
  const { ids, samples, groups, classes } = dataset;
  const at = new Map(ids.map((id, i) => [id, i]));
  const tests = new Set(ids.filter((_, i) => dataset.roles[i] === "test"));
  // Sample information, batches and classes are in the dataset. The other reference values are read here: from the row of the
  // same id, or, where a spectrum has its row by the name of its file, by the reader.
  const rowOf = new Map(host.ids.map((id, row) => [id.normalize("NFC"), row]));
  const rows = ids.map((id) => rowOf.get(String(id).normalize("NFC")));
  const byId = rowOf.size === host.ids.length && !rows.includes(undefined);
  // (Classes with a missing entry are none for the readers: that column is read here, too.)
  const gapped = choice.classes !== null && !classes;
  const names = columns.map(({ header }) => header).filter((header) => choice.other.includes(header) || (gapped && header === choice.classes));
  const others = !names.length
    ? []
    : byId
      ? sampleColumns(names.map((name) => ({ name, cells: rows.map((row) => columns.find(({ header }) => header === name).cells[row]) })), null).samples
      : host.read(optionsFor(columns, { ...choice, classes: gapped ? null : choice.classes, samples: names, other: [], leftOut: [...choice.samples, ...choice.leftOut] }, true)).samples.columns;
  const text = (values) => ({ type: "text", values });
  // (Both lists stand in the order of the file.)
  const entries = new Map([...choice.samples.map((name, k) => [name, ["sample", samples.columns[k]]]), ...names.map((name, k) => [name, ["other", others[k]]])]);
  if (choice.group !== null) entries.set(choice.group, ["batches", text(groups)]);
  if (choice.classes !== null) entries.set(choice.classes, ["classes", text(classes ?? ids.map((_, i) => (isNone(entries.get(choice.classes)[1].values[i]) ? null : entryLabel(entries.get(choice.classes)[1], i))))]);
  const all = columns.filter(({ header }) => entries.has(header)).map(({ header }) => ({ header, role: entries.get(header)[0], column: entries.get(header)[1] }));

  /** Every column of the file in use beside the reference values: { header, role, column, hidden }. `hidden`: it holds what is hidden of the rows for which isTest(id) is true. */
  const list = () => {
    const guard = guarded(host.key, columns, host.hiddenKeys);
    const more = new Set(guard.hidden ? host.testIds() : []);
    return {
      hidden: guard.hidden,
      isTest: (id) => tests.has(id) || more.has(id),
      columns: all.map((one) => ({ ...one, hidden: guard.hidden && (one.role === "other" || one.role === "classes" || guard.sure.has(one.header) || guard.unsure.has(one.header)) })),
    };
  };
  const row = (id) => at.get(id);
  return {
    list,
    row,
    /** The columns for a CSV file with a line per sample, after those it has: [[header, (id) => entry]]. `batches`: with the column of batches, for a study that uses others. */
    inFiles(taken, batches) {
      const names = new Set(taken);
      return list().columns.filter(({ role, hidden }) => !hidden && role !== "classes" && (role !== "batches" || batches)).map(({ header, column }) => {
        const name = freeName(header, names);
        names.add(name);
        return [name, (id) => entryText(column, row(id))];
      });
    },
    /** The headers of the columns that can give the batches. */
    forBatches: () => list().columns.filter(({ role, hidden }) => role === "sample" && !hidden).map(({ header }) => header),
    /** The batches that such a column gives: { labels }, one per row, or { problem }. */
    batches(header) {
      const column = list().columns.find((one) => one.header === header && one.role === "sample" && !one.hidden)?.column;
      if (!column) return { problem: "Choose a column. (While test results are hidden, a column that holds some cannot be used.)" };
      const without = ids.filter((_, i) => isNone(column.values[i]));
      return without.length ? { problem: noBatch(header, without) } : { labels: ids.map((_, i) => entryLabel(column, i)) };
    },
  };
}

// ---------------------------------------------------------------- saved files

/** What is wrong with what a saved analysis says of its columns, or "". `reader`: who reads it. */
export function choiceProblem({ read, requires }, reader = "this page") {
  const named = Array.isArray(requires) && requires.includes("column-choice");
  if ((read !== undefined) !== named) return named ? "it requires a choice of columns and does not say which" : "it carries a choice of columns but does not list it among what it requires";
  if (!named) return "";
  const text = (value) => typeof value === "string" && value.trim() !== "" && value.length <= 1000;
  const list = (value) => Array.isArray(value) && value.length <= 1000 && value.every(text);
  const form = read && typeof read === "object" && [read.response, read.group, read.classes].every((value) => value === null || text(value)) && (read.response !== null || read.classes !== null) && [read.samples, read.other, read.leftOut].every(list);
  return form ? "" : `what it says of its columns is not in a form ${reader} reads`;
}

/**
 * Why a saved analysis was made with other columns than the study on screen,
 * or "". The SHA-256 is that of the file, so it does not tell one column of
 * reference values from another. `info` and `dataset`: the study on screen.
 */
export function readingProblem(saved, name, info, dataset) {
  const { read } = saved;
  const why = choiceProblem(saved);
  if (why) return `${name} was not opened: ${why}. Nothing changed.`;
  const own = info.columns?.choice;
  const header = dataset.responseUnit ? `${dataset.responseName} (${dataset.responseUnit})` : dataset.responseName;
  const here = own ?? { response: header || null, classes: dataset.className ?? null };
  const again = `Choose it under ${place()}, then open the file again. Nothing changed.`;
  let theirs;
  if (read) theirs = read;
  else {
    if (!/~read-[0-9a-f]{16}(~|$)/.test(info.key)) {
      const group = saved.batches?.readOptions?.group;
      if (typeof group !== "string" || (group !== here.response && group !== here.classes)) return "";
      return `${name} was saved with ${quoted(group)} as the batches, and this page reads it as the ${group === here.response ? "reference values" : "classes"}. ${again}`;
    }
    theirs = info.columns?.plain ?? null;
    if (!theirs) return `${name} was saved with the columns that the page takes without a choice, and this page reads ${asWords(here)}. Open the spectra again and choose the columns it was made with, then open the file again. Nothing changed.`;
  }
  // (A study without a choice knows its reference values by name and unit.)
  const same = (a, b) => a === b || (!own && a !== null && b !== null && nameAndUnit(a).name === nameAndUnit(b).name && nameAndUnit(a).unit === nameAndUnit(b).unit);
  for (const [what, words] of [["response", "the reference values"], ["classes", "the classes"]]) {
    if (same(theirs[what], here[what])) continue;
    return `${name} was saved with ${theirs[what] === null ? `no column as ${words}` : `${quoted(theirs[what])} as ${words}`}, and this page reads ${here[what] === null ? "none" : quoted(here[what])}. ${again}`;
  }
  return "";
}

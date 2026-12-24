// Information about the samples of a dataset: columns of any name beside the
// spectra (temperature, operator, time), one value per row. No DOM, no
// engine: used by patworks.js in a page, in the script cell's worker and
// under Node.
//
// A SampleTable is data only: { ids, columns: [{ name, type, unit, values,
// text?, zone? }] }, so a worker message or JSON of it can be read back.
//   ids      the row ids it was made for: a Dataset leaves out a table made
//            for other rows, so that no row is given another row's entries
//   type     "number" (missing: NaN), "text" (missing: null) or "time"
//            (milliseconds, missing: NaN)
//   text     of a time column: the entries as they were written
//   zone     of a time column: "given", or "none" (a clock reading, stored
//            as if UTC and never compared with a time that has a zone)
// Everything in it is frozen, plain lists included: a function that reads it
// after a wait reads what it was given.

import { nameAndUnit, namesIds, readTime, sampleColumns, textColumns } from "./csv.js";

class SampleError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const TYPES = ["number", "text", "time"];
const COLUMN_KEYS = ["name", "type", "unit", "values", "text", "zone"];
const isList = (value) => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
export const isMissing = (value) => value === null || value === undefined || Number.isNaN(value) || (value instanceof Date && Number.isNaN(value.getTime()));

/** The entry of a column at row `i` as text, "" when missing. */
export function entryText({ type, values, text }, i) {
  const value = values[i];
  if (isMissing(value)) return "";
  return type === "time" ? text[i] : String(value);
}

/**
 * The entry of a column at row `i` as a label. A moment has one text however
 * it was written: "2026-01-31", "2026-01-31 14:05", with a Z (UTC) when the
 * column has time zones.
 */
export function entryLabel(column, i) {
  const { type, values, zone } = column;
  if (type !== "time" || isMissing(values[i])) return entryText(column, i);
  const [day, clock] = new Date(values[i]).toISOString().slice(0, -1).split("T");
  const short = clock.replace(/(:00)?\.000$/, "");
  return zone === "given" ? `${day} ${short}Z` : short === "00:00" ? day : `${day} ${short}`;
}

/**
 * The positions of the rows in the order of a column without missing entries:
 * numbers and times by value, text in natural order ("R2" before "R10",
 * whatever the language of the device). Equal entries keep their order.
 * INVALID_ORDER for text that is dates or times nobody can put in order.
 */
export function orderOf({ name, type, values }) {
  const rows = values.map((_, i) => i);
  if (type !== "text") return rows.sort((a, b) => values[a] - values[b] || a - b);
  const fail = (why) => {
    throw new SampleError("INVALID_ORDER", `${name} is text: ${why}, so they cannot be put in order.`, { column: name });
  };
  if (values.every((value) => readTime(value))) fail("some entries have a time zone and some have none");
  if (values.every((value) => /^\d{1,2}[./-]\d{1,2}[./-](\d{4}|\d{2})(\D|$)/.test(value))) fail(`entries such as "${values[0]}" do not say which number is the day (write 2026-01-31)`);
  const natural = new Intl.Collator("en", { numeric: true }).compare;
  return rows.sort((a, b) => natural(values[a], values[b]) || (values[a] < values[b] ? -1 : values[a] > values[b] ? 1 : a - b));
}

const frozenColumn = ({ name, type, unit, values, text, zone }) =>
  Object.freeze({ name, type, unit, values: Object.freeze(values), ...(type === "time" ? { text: Object.freeze(text), zone } : {}) });

export class SampleTable {
  /** ids: one per row; columns: as frozenColumn gives them (patworks.js makes tables with sampleTable()). */
  constructor(ids, columns) {
    this.ids = Object.freeze(Array.from(ids));
    this.columns = Object.freeze(columns);
    Object.freeze(this);
  }

  /** The names of the columns, in order. */
  get names() {
    return this.columns.map((column) => column.name);
  }

  /** The column called `name`, or the only one called so without its unit ("Temperature" for "Temperature (°C)"); null when there is none. */
  column(name) {
    const key = String(name).normalize("NFC");
    const exact = this.columns.find((column) => column.name === key);
    if (exact) return exact;
    const near = this.columns.filter((column) => nameAndUnit(column.name).name === key);
    return near.length === 1 ? near[0] : null;
  }

  /** What is known of the row at position `i`: { name: value }. */
  row(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.ids.length) throw new SampleError("UNKNOWN_ROW", `Row position ${i} is outside 0-${this.ids.length - 1}.`);
    const out = Object.create(null); // a column called "__proto__" is a column like any other
    for (const { name, values } of this.columns) out[name] = values[i];
    return out;
  }

  /** The rows at `positions`, in that order; `ids`: their new ids (default: those they have). A position below 0 gives a row of missing entries. */
  take(positions, ids = Array.from(positions, (row) => this.ids[row])) {
    const at = (list, missing) => Array.from(positions, (row) => (row < 0 ? missing : list[row]));
    return new SampleTable(ids, this.columns.map((column) => frozenColumn({ ...column, values: at(column.values, column.type === "text" ? null : NaN), ...(column.text ? { text: at(column.text, "") } : {}) })));
  }
}

/** A column given by a script or read back from JSON, checked and frozen; `rows` is what it must hold. */
function checkedColumn(given, rows, k) {
  if (given === null || typeof given !== "object" || Array.isArray(given)) throw new SampleError("INVALID_OPTION", `Column ${k + 1} of samples must be { name, values }.`);
  for (const key of Object.keys(given)) if (!COLUMN_KEYS.includes(key)) throw new SampleError("INVALID_OPTION", `"${key}" is not a field of a column of samples (${COLUMN_KEYS.join(", ")}).`);
  if (typeof given.name !== "string" || given.name.trim() === "") throw new SampleError("INVALID_OPTION", `Column ${k + 1} of samples needs a name (a non-empty string).`);
  const name = given.name.trim().normalize("NFC");
  if (name === "id" || name === "role") throw new SampleError("INVALID_OPTION", `A column of samples cannot be called "${name}": every row has its own ${name}.`);
  const refuse = (what, i) => new SampleError("INVALID_OPTION", `${name}${i === undefined ? "" : `, row ${i + 1}`}: ${what}`);
  const list = (value, what) => {
    if (!isList(value)) throw refuse(`${what} must be a list with one entry per row (${rows}).`);
    if (value.length !== rows) throw new SampleError("SHAPE_MISMATCH", `${name} has ${value.length} ${what} for ${rows} rows.`);
    return Array.from(value);
  };
  const values = list(given.values, "values");
  const unit = given.unit ?? nameAndUnit(name).unit;
  if (typeof unit !== "string") throw refuse("unit must be a string.");
  let type = given.type;
  if (type === undefined) {
    const kinds = new Set(values.filter((v) => !isMissing(v)).map((v) => (typeof v === "boolean" ? "number" : v instanceof Date ? "Date" : typeof v)));
    if (kinds.size > 1) throw refuse(`the values are of several kinds (${[...kinds].join(", ")}); give one kind, or say { type: "text" }.`);
    type = { string: "text", Date: "time" }[[...kinds][0]] ?? "number";
  }
  if (!TYPES.includes(type)) throw refuse(`type must be "number", "text" or "time".`);
  if (type === "number") {
    return frozenColumn({
      name, type, unit,
      values: values.map((v, i) => {
        if (isMissing(v)) return NaN;
        if (typeof v !== "number" && typeof v !== "boolean") throw refuse(`${typeof v === "string" ? JSON.stringify(v) : `a ${typeof v}`} is not a number.`, i);
        return Number(v);
      }),
    });
  }
  if (type === "text") {
    return frozenColumn({
      name, type, unit,
      values: values.map((v, i) => {
        if (isMissing(v)) return null;
        if (!["string", "number", "boolean"].includes(typeof v) && !(v instanceof Date)) throw refuse(`a ${typeof v} is not text.`, i);
        const text = v instanceof Date ? v.toISOString() : String(v);
        return text.trim() === "" ? null : text;
      }),
    });
  }
  // Times: what a table holds (milliseconds with their text and zone), dates, milliseconds, or text as the readers take it.
  const written = given.text === undefined ? null : list(given.text, "texts");
  if (given.zone !== undefined && given.zone !== "given" && given.zone !== "none") throw refuse('zone must be "given" or "none".');
  const zones = new Set();
  const texts = [];
  const times = values.map((v, i) => {
    if (isMissing(v) || (typeof v === "string" && v.trim() === "")) {
      texts.push("");
      return NaN;
    }
    const time = typeof v === "string" ? readTime(v.trim()) : v instanceof Date ? { at: v.getTime(), zone: "given" } : typeof v === "number" && Math.abs(v) <= 8.64e15 ? { at: v, zone: given.zone ?? "given" } : null;
    if (!time) throw refuse(`${typeof v === "string" ? JSON.stringify(v) : String(v)} is not a date and time as 2026-01-31 14:05.`, i);
    zones.add(time.zone);
    const iso = new Date(time.at).toISOString();
    texts.push(typeof written?.[i] === "string" ? written[i] : typeof v === "string" ? v.trim() : time.zone === "none" ? iso.slice(0, -1) : iso);
    return time.at;
  });
  if (zones.size > 1) throw refuse("some times have a time zone and some have none, so they cannot be put in order.");
  return frozenColumn({ name, type, unit, values: times, text: texts, zone: [...zones][0] ?? given.zone ?? "none" });
}

const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The table of a dataset with the rows `ids`, from a SampleTable, its plain
 * copy { ids, columns }, or a list of columns { name, values, unit, type }.
 * null when there is no column, or when the table was made for other rows.
 */
export function sampleTable(given, ids) {
  if (given === null || given === undefined) return null;
  if (given instanceof SampleTable) return given.columns.length && sameIds(given.ids, ids) ? given : null;
  const columns = Array.isArray(given) ? given : given.columns;
  if (!Array.isArray(columns)) throw new SampleError("INVALID_OPTION", "samples must be a list of columns { name, values }, or the samples of a dataset.");
  if (given.ids !== undefined && !(Array.isArray(given.ids) && sameIds(given.ids, ids))) return null;
  const checked = columns.map((column, k) => checkedColumn(column, ids.length, k));
  const seen = new Set();
  for (const { name } of checked) {
    if (seen.has(name)) throw new SampleError("INVALID_OPTION", `Two columns of samples are called "${name}".`);
    seen.add(name);
  }
  return checked.length ? new SampleTable(ids, checked) : null;
}

/** `table` (or null) with the columns of `added`, a table of the same rows; a column that is there already is replaced where it stands. */
export function withColumns(table, added) {
  if (!table) return added;
  const fresh = new Map(added.columns.map((column) => [column.name, column]));
  const columns = table.columns.map((column) => {
    const other = fresh.get(column.name);
    fresh.delete(column.name);
    return other ?? column;
  });
  return new SampleTable(table.ids, [...columns, ...fresh.values()]);
}

/** `table` without the columns called `names`; null when none is left. */
export function withoutColumns(table, names) {
  const columns = table.columns.filter((column) => !names.includes(column.name));
  return columns.length ? new SampleTable(table.ids, columns) : null;
}

/**
 * What join() adds to the rows `ids`, whose entries of the column `own` are
 * looked up in the column `key` of `given`: a sample table, a list of columns
 * or { columns } (one may be called "id"), or CSV text. Numbers are compared
 * as numbers, all else as text; a missing entry matches nothing. Gives { table
 * (null without other columns), lost (the ids without a match), notes }.
 */
export function joined(given, key, own, ids) {
  const refuse = (code, message, details) => {
    throw new SampleError(code, message, details);
  };
  let names;
  let read; // (places, asKey): the columns there, for sampleTable()
  let rows;
  const notes = [];
  if (typeof given === "string") {
    const columns = textColumns(given);
    names = columns.map(({ name }) => name);
    rows = columns[0]?.cells.length ?? 0;
    read = (at, asKey) => {
      // (Ids and other text are compared as they are written: "1.10" is not the number 1.1.)
      if (asKey && own.type === "text") return at.map((j) => ({ name: "key", type: "text", values: columns[j].cells.map((cell) => cell.trim()) }));
      const made = sampleColumns(at.map((j) => columns[j]), null);
      if (!asKey) notes.push(...made.notes);
      return made.samples;
    };
  } else {
    const columns = Array.isArray(given) ? given : given?.columns;
    if (!isList(columns)) refuse("INVALID_OPTION", "join needs a table: a dataset with samples, { columns: [{ name, values }, ...] }, or the text of a CSV file.");
    const all = given.ids && key === "id" ? [{ name: "id", type: "text", values: given.ids }, ...columns] : columns;
    names = all.map((column) => (typeof column?.name === "string" ? column.name.trim().normalize("NFC") : ""));
    rows = all[0]?.values?.length ?? 0;
    read = (at, asKey) => at.map((j) => (asKey ? { ...all[j], name: "key" } : all[j])); // (no column of samples may be called "id")
  }
  const find = (test) => names.flatMap((name, j) => (test(name) ? [j] : []));
  const wanted = key.normalize("NFC");
  const places = [find((name) => name === wanted), find((name) => nameAndUnit(name).name === wanted), wanted === "id" ? find(namesIds) : []].find((list) => list.length) ?? [];
  if (places.length !== 1) refuse("NO_COLUMN", `The table has ${places.length ? `several columns` : "no column"} ${wanted === "id" ? "of ids" : `"${key}"`}. Its columns are ${names.join(", ")}.`, { columns: names });
  const all = Array.from({ length: rows }, (_, i) => String(i));
  const [there] = sampleTable(read(places, true), all).columns;
  const both = own.type === there.type && own.type !== "text" && own.zone === there.zone;
  const entry = (column, i) => (isMissing(column.values[i]) ? undefined : both ? column.values[i] : entryLabel(column, i).normalize("NFC"));
  const at = new Map();
  for (let i = 0; i < rows; i++) {
    const value = entry(there, i);
    if (value === undefined) continue;
    if (at.has(value)) refuse("DUPLICATE_KEY", `The table has "${entryText(there, i)}" twice in ${names[places[0]]}; each key may occur once.`, { column: names[places[0]], key: entryText(there, i), id: "patworks:data:DuplicateKey" });
    at.set(value, i);
  }
  const positions = ids.map((_, i) => at.get(entry(own, i)) ?? -1);
  const others = names.flatMap((_, j) => (j === places[0] ? [] : [j]));
  return { table: others.length ? sampleTable(read(others), all).take(positions, ids) : null, lost: ids.filter((_, i) => positions[i] < 0), notes };
}

/**
 * The tables of several datasets, one under the other: [{ table (or null),
 * rows }] and the ids of all rows. Columns by name, the first dataset's
 * order, then the new ones; missing where a dataset has no such column. A
 * column stays what it is when all agree (one without any entry agrees with
 * all); otherwise, and for times with and without a zone, it becomes text.
 */
export function stackTables(parts, ids) {
  const names = [...new Set(parts.flatMap(({ table }) => table?.names ?? []))];
  if (!names.length) return null;
  const columns = names.map((name) => {
    const pieces = parts.map(({ table, rows }) => ({ rows, column: table?.columns.find((column) => column.name === name) ?? null }));
    const present = pieces.flatMap(({ column }) => (column ? [column] : []));
    const units = [...new Set(present.map((column) => column.unit).filter((unit) => unit !== ""))];
    if (units.length > 1) throw new SampleError("UNIT_MISMATCH", `${name} is in ${units.map((unit) => `"${unit}"`).join(" and in ")}: bring it to one unit first, or leave it out with withoutSamples("${name}").`, { column: name, units });
    const filled = present.filter((column) => column.values.some((value) => !isMissing(value)));
    const kinds = new Set(filled.map((column) => column.type + (column.zone ?? "")));
    const { type, zone } = kinds.size > 1 ? { type: "text" } : (filled[0] ?? present[0]);
    const values = [];
    const text = [];
    for (const { column, rows } of pieces) {
      for (let i = 0; i < rows; i++) {
        const missing = !column || isMissing(column.values[i]);
        values.push(missing ? (type === "text" ? null : NaN) : type === "text" ? entryText(column, i) : column.values[i]);
        if (type === "time") text.push(missing ? "" : column.text[i]);
      }
    }
    return frozenColumn({ name, type, unit: units[0] ?? "", values, text, zone });
  });
  return new SampleTable(ids, columns);
}

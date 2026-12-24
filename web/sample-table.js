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

// Text that says a time in a way natural order gets wrong. One such entry is
// enough: the others would be put around it. (No lookbehind: older Safari.)
// 05/03/2026 anywhere in an entry, 5/3/26 anywhere, 5.3.26 or 5-3-26 at its start
const DAY_OR_MONTH = /(^|\D)\d{1,2}[./-]\d{1,2}[./-]\d{4}(\D|$)|(^|\D)\d{1,2}\/\d{1,2}\/\d{2}(\D|$)|^\d{1,2}[./-]\d{1,2}[./-]\d{2}(\D|$)/;
// 31-Jan-2026, 31Jan26, Jan 2026: a month's name beside a number; 31. januar 2026: in other languages only in a date with its year
const MONTH = "(jan(uary?)?|feb(ruary?)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|o[ck]t(ober)?|nov(ember)?|de[cz](ember)?)";
const ANY_MONTH = "(jan|feb|f[eé]v|m[aä]r|mrt|apr|avr|abr|ma[iyjg]|jui?n|jui?l|giu|lug|aug|ago|ao[uû]|sep|set|o[ckt]t|out|nov|de[czs]|di[cz]|ene|gen)\\p{L}*";
const GAP = "[-./, ]*";
const YEAR = "(19|20)\\d\\d";
const NAMED_MONTH = new RegExp(`\\d${GAP}${MONTH}(\\P{L}|$)|(^|\\P{L})${MONTH}${GAP}(\\d{1,2}|${YEAR})(\\D|$)|\\d${GAP}${ANY_MONTH}${GAP}${YEAR}(\\D|$)|(^|\\P{L})${ANY_MONTH}${GAP}\\d{1,2}[-./, ]+${YEAR}(\\D|$)`, "iu");
const ONLY_NAME = new RegExp(`^(${MONTH}|(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?)\\.?$`, "i");
const HALF_DAY = /\d\s*[ap]\.?m\.?(\P{L}|$)/iu;
// Dates that natural order gets right (2026-01-31, 2026-1-5, 20260131) and hours, when every entry begins with one
const YEAR_FIRST = /^(\d{4}([-./])\d{1,2}\2\d{1,2}|(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01]))(\D|$)/;
const HOUR = /^\d{1,2}:\d\d(\D|$)/;
const NUMBER = /^[+-]?\d+([.,]\d+)?$/;

/** Why text cannot be put in order, or null; `natural` compares two entries. */
function noOrder(values, natural) {
  const quoted = (value) => `"${value}"`;
  const such = (pattern) => values.find((value) => pattern.test(value));
  const date = such(DAY_OR_MONTH);
  if (date !== undefined) return `entries such as ${quoted(date)} do not say which number is the day (write 2026-01-31)`;
  const month = such(NAMED_MONTH);
  if (month !== undefined) return `entries such as ${quoted(month)} hold the name of a month (write 2026-01-31)`;
  if (values.every((value) => ONLY_NAME.test(value))) return `the entries are names of months or days, such as ${quoted(values[0])} (write 2026-01-31)`;
  const half = such(HALF_DAY);
  if (half !== undefined) return `entries such as ${quoted(half)} are hours with AM or PM (write 14:05, or 2026-01-31 14:05)`;
  for (const [what, pattern, alike] of [["dates", YEAR_FIRST, YEAR_FIRST], ["hours", HOUR, /^\d+:\d/]]) {
    const one = such(pattern);
    const other = values.find((value) => !alike.test(value));
    if (one !== undefined && other !== undefined) return `some entries are ${what} (${quoted(one)}) and some are not (${quoted(other)})`;
  }
  const marks = new Map(values.map((value) => [YEAR_FIRST.exec(value)?.[2] ?? "", value]));
  if (marks.size > 1) return `the dates are written in several ways (${[...marks.values()].slice(0, 2).map(quoted).join(", ")})`;
  const zoned = values.find((value) => readTime(value)?.zone === "given");
  const plain = values.find((value) => readTime(value)?.zone !== "given");
  if (zoned !== undefined && plain !== undefined) return "some entries have a time zone and some have none";
  // A number column with one entry that is none: "0.25" would come after "0.5".
  const numbers = values.filter((value) => NUMBER.test(value));
  if (numbers.length < values.length) {
    const size = (value) => Number(value.replace(",", "."));
    numbers.sort(natural);
    const wrong = numbers.findIndex((value, k) => k > 0 && size(numbers[k - 1]) > size(value));
    if (wrong > 0) return `some entries are numbers (${quoted(numbers[wrong])}) and some are not (${quoted(values.find((value) => !NUMBER.test(value)))})`;
  }
  return null;
}

/**
 * The positions of the rows in the order of a column without missing entries:
 * numbers and times by value, text in natural order ("R2" before "R10",
 * whatever the language of the device). Equal entries keep their order.
 * INVALID_ORDER for text with dates or times that this order gets wrong.
 */
export function orderOf({ name, type, values }) {
  const rows = values.map((_, i) => i);
  if (type !== "text") return rows.sort((a, b) => values[a] - values[b] || a - b);
  // Text of a script that is dates and times throughout goes by the moment.
  const times = values.map(readTime);
  if (times.every(Boolean) && new Set(times.map(({ zone }) => zone)).size === 1) return rows.sort((a, b) => times[a].at - times[b].at || a - b);
  const natural = new Intl.Collator("en", { numeric: true }).compare;
  const why = noOrder(values, natural);
  if (why) throw new SampleError("INVALID_ORDER", `${name} is text: ${why}, so they cannot be put in order.`, { column: name });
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
  let notes = [];
  if (typeof given === "string") {
    const columns = textColumns(given);
    names = columns.map(({ name }) => name);
    rows = columns[0]?.cells.length ?? 0;
    read = (at, asKey) => {
      // (Ids and other text are compared as they are written: "1.10" is not the number 1.1.)
      if (asKey && own.type === "text") return at.map((j) => ({ name: "key", type: "text", values: columns[j].cells.map((cell) => cell.trim()) }));
      const made = sampleColumns(at.map((j) => columns[j]), null);
      if (!asKey) notes = made.notes;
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

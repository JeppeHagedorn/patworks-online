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
//   text     of a time column: the entries as they were written; of a number
//            column too, when its file writes one of them otherwise than the
//            number is ("10.0", not 10), or with decimals ("1.10", not 1.1)
//   zone     of a time column: "given", or "none" (a clock reading, stored
//            as if UTC and never compared with a time that has a zone)
// Everything in it is frozen, plain lists included: a function that reads it
// after a wait reads what it was given.

import { nameAndUnit, namesIds, numberTwice, readTime, sampleColumns, textColumns } from "./csv.js";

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

/** The entry of a column at row `i` as text, "" when missing: a time as it was written, and a number as its file has it ("1.10", not "1.1") where the column says so. */
export const entryText = ({ values, text }, i) => (isMissing(values[i]) ? "" : (text?.[i] ?? String(values[i])));

/** The number that a label is, with a decimal point or comma; NaN when it is none, or has more digits than a number tells apart. */
export const amountOf = (label) => (/^\s*[+-]?(\d+[.,]?\d*|[.,]\d+)(e[+-]?\d+)?\s*$/i.test(label) && label.replace(/\D/g, "").length <= 15 ? Number(label.replace(",", ".")) : NaN);

/**
 * The entries of number columns beside each other, as they are written. A
 * column that does not know how takes the words of the others for the same
 * number ("10.0" for 10), and its own where they have none.
 */
export function entriesTogether(columns) {
  const words = new Map();
  for (const { values, text } of columns) text?.forEach((entry, i) => (entry === String(values[i]) || !words.has(values[i])) && words.set(values[i], entry));
  return columns.map((column) => column.values.map((v, i) => (column.text || isMissing(v) ? entryText(column, i) : (words.get(v) ?? String(v)))));
}

/**
 * The entry of a column at row `i` as a label: its text, but a moment has one
 * however it was written: "2026-01-31", "2026-01-31 14:05", with a Z (UTC) when the
 * column has time zones.
 */
export function entryLabel(column, i) {
  const { type, values, zone } = column;
  if (type !== "time" || isMissing(values[i])) return entryText(column, i);
  const [day, clock] = new Date(values[i]).toISOString().slice(0, -1).split("T");
  const short = clock.replace(/(:00)?\.000$/, "");
  return zone === "given" ? `${day} ${short}Z` : short === "00:00" ? day : `${day} ${short}`;
}

/** How the entries of a column can be put in order: sortBy() and makeSplits() take one of these as orderAs. */
export const ORDERS = ["number", "time", "label"];
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const quoted = (value) => `"${value}"`;
const sign = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The order of a column without missing entries, as { rows, equal }: the
 * positions of the rows, and whether two of them are equal in it (they stay
 * as they stand). What a text means is not guessed. `as` says it: "number" by
 * value, "time" by moment, "label" in natural order (S2 before S10, whatever
 * the language of the device). Without it numbers and times go by what they
 * are; groups and classes (`column.label`) that are numbers too, when every
 * two of them stand alike as labels and by value; anything else is
 * INVALID_ORDER. `ids` names the rows; `typed`: the number column that holds
 * the values of these groups or classes; `comma`: numbers in text have a
 * decimal comma, as in the file.
 */
export function orderOf(column, as, ids, { typed, comma } = {}) {
  const { name, type, label, values } = column;
  const texts = values.map((_, i) => entryText(column, i).trim());
  const refuse = (why) => new SampleError("INVALID_ORDER", `${name} ${why}`, { column: name });
  const by = (compare) => ({ rows: values.map((_, i) => i).sort((a, b) => compare(a, b) || a - b), equal: (a, b) => compare(a, b) === 0 });
  const natural = new Intl.Collator("en", { numeric: true }).compare;
  const numberIn = (text) => (NUMBER.test(text) ? Number(text) : NaN);
  const sizes = typed?.values ?? (type === "number" ? values : texts.map((text) => numberIn(comma ? text.replace(",", ".") : text)));
  const byValue = (list) => by((a, b) => sign(list[a], list[b]));
  if (as === "label" && type !== "time") {
    // A number of a script or a workbook does not know how it was written (1.10 is 1.1), and neither do groups made of it: the text of the column does.
    const numbers = type === "number" ? column : typed && texts.every((text, i) => text === String(sizes[i])) ? typed : null;
    if (numbers && !numbers.text && !sizes.every(Number.isInteger)) throw refuse('holds numbers, and 1.10 as a number is 1.1, so they cannot be put in order as labels: give the column as text (in a workbook: cells formatted as text), or orderAs: "number".');
    const labels = numbers?.text ?? texts;
    return by((a, b) => natural(labels[a], labels[b]));
  }
  if (as === "number" || (as === undefined && type === "number" && !label)) {
    const none = sizes.findIndex(Number.isNaN);
    if (none >= 0) throw refuse(`cannot go by value: ${quoted(texts[none])} (${ids[none]}) is no number (write 1234.5, without a unit).`);
    return byValue(sizes);
  }
  if (type === "time") return byValue(values);
  const times = texts.map(readTime);
  if (as === "time" || times.every(Boolean)) {
    const none = times.indexOf(null);
    if (none >= 0) throw refuse(`cannot go by the moment: ${quoted(texts[none])} (${ids[none]}) is no time (write 2026-01-31 14:05).`);
    const other = times.findIndex(({ zone }) => zone !== times[0].zone);
    if (other >= 0) throw refuse(`cannot go by the moment: of ${quoted(texts[0])} (${ids[0]}) and ${quoted(texts[other])} (${ids[other]}) only one has a time zone.`);
    if (as === "time") return byValue(times.map(({ at }) => at));
    throw refuse('is text that holds times: give orderAs: "time" to go by the moment.');
  }
  if (!sizes.some(Number.isNaN)) {
    if (!label) throw refuse('is text that holds numbers: give orderAs: "number" to go by value, or "label" for names (S2 before S10).');
    const order = by((a, b) => natural(texts[a], texts[b]));
    // (Two neighbours are enough: when each pair of them stands alike in both orders, every pair does.)
    const k = order.rows.findIndex((row, k) => k > 0 && sign(sizes[order.rows[k - 1]], sizes[row]) !== Math.sign(natural(texts[order.rows[k - 1]], texts[row])));
    if (k < 0) return order;
    throw refuse(`holds labels, and ${quoted(texts[order.rows[k - 1]])} and ${quoted(texts[order.rows[k]])} do not stand alike as labels and as numbers: give orderAs: "label" (1.9 before 1.10) or "number" (1.10 before 1.9).`);
  }
  throw refuse(`is text, such as ${quoted(texts[0])}, which has no order of its own. Days and times are written as 2026-01-31 14:05 (withSamples() can put such a column in its place), amounts as numbers in one unit; names go by orderAs: "label" (S2 before S10).`);
}

const frozenColumn = ({ name, type, unit, values, text, zone }) =>
  Object.freeze({ name, type, unit, values: Object.freeze(values), ...(text && type !== "text" ? { text: Object.freeze(text) } : {}), ...(type === "time" ? { zone } : {}) });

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
    const numbers = values.map((v, i) => {
      if (isMissing(v)) return NaN;
      if (typeof v !== "number" && typeof v !== "boolean") throw refuse(`${typeof v === "string" ? JSON.stringify(v) : `a ${typeof v}`} is not a number.`, i);
      return Number(v);
    });
    // How they were written, unless a script has changed the numbers since.
    const says = isList(given.text) && given.text.length === rows && numbers.every((v, i) => (Number.isNaN(v) ? given.text[i] === "" : given.text[i] !== "" && Number(given.text[i]) === v));
    return frozenColumn({ name, type, unit, values: numbers, ...(says ? { text: Array.from(given.text) } : {}) });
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
 * or { columns } (one may be called "id"), or CSV text. `theirs` is that
 * column when it is the groups or classes of a dataset (`label`). Two columns
 * of times are compared by the moment, and so are times with the entries of a
 * text that are times; two columns of numbers by value, unless one is groups
 * or classes; all else as it is written. But labels that were made of numbers
 * (`numbers`: that column) also match a whole number by value ("10.0" and 10),
 * where no two entries of a side are that number: 1.10 and 1.1 may be two
 * lots, 10.0 and 10 are not. A missing entry matches nothing.
 * Gives { table (null without other columns), lost (the ids without a match),
 * notes }.
 */
export function joined(given, key, own, ids, theirs = null) {
  const refuse = (code, message, details) => {
    throw new SampleError(code, message, details);
  };
  let names;
  let read; // the columns at these places, for sampleTable()
  let rows;
  let cells = null; // of CSV text: the entries as they are written, "1.10" and not 1.1
  let notes = [];
  if (typeof given === "string") {
    const columns = textColumns(given);
    names = columns.map(({ name }) => name);
    rows = columns[0]?.cells.length ?? 0;
    cells = (j) => columns[j].cells;
    read = (at) => {
      const made = sampleColumns(at.map((j) => columns[j]), null);
      notes = made.notes;
      return made.samples;
    };
  } else {
    const columns = Array.isArray(given) ? given : given?.columns;
    if (!isList(columns)) refuse("INVALID_OPTION", "join needs a table: a dataset with samples, { columns: [{ name, values }, ...] }, or the text of a CSV file.");
    const all = given.ids && key === "id" ? [{ name: "id", type: "text", values: given.ids }, ...columns] : columns;
    names = all.map((column) => (typeof column?.name === "string" ? column.name.trim().normalize("NFC") : ""));
    rows = all[0]?.values?.length ?? 0;
    read = (at) => at.map((j) => all[j]);
  }
  const find = (test) => names.flatMap((name, j) => (test(name) ? [j] : []));
  const wanted = key.normalize("NFC");
  const places = [find((name) => name === wanted), find((name) => nameAndUnit(name).name === wanted), wanted === "id" ? find(namesIds) : []].find((list) => list.length) ?? [];
  if (places.length !== 1) refuse("NO_COLUMN", `The table has ${places.length ? `several columns` : "no column"} ${wanted === "id" ? "of ids" : `"${key}"`}. Its columns are ${names.join(", ")}.`, { columns: names });
  const all = Array.from({ length: rows }, (_, i) => String(i));
  // (No column of samples may be called "id".)
  const there = theirs ?? { ...sampleTable(read(places).map((column) => ({ ...column, name: "key" })), all).columns[0], cells: cells?.(places[0]) };
  // (An id may be called "NA"; in another column that is a missing entry.)
  const written = (column, i) => (column.cells && (wanted === "id" || !isMissing(column.values[i])) ? column.cells[i] : entryText(column, i)).trim().normalize("NFC");
  const types = [own.type, there.type];
  const byValue = types.every((type) => type === "number") && !own.label && !there.label;
  const byMoment = types.includes("time") && !types.includes("number");
  const moment = (column, i) => {
    const time = column.type === "time" ? { at: column.values[i], zone: column.zone } : readTime(written(column, i));
    return time && !isMissing(time.at) ? `\0${time.zone} ${time.at}` : undefined; // (no text begins so)
  };
  const entry = (column, i) => (byValue ? (isMissing(column.values[i]) ? "" : column.values[i]) : ((byMoment ? moment(column, i) : undefined) ?? written(column, i)));
  const at = new Map();
  for (let i = 0; i < rows; i++) {
    const value = entry(there, i);
    if (value === "") continue;
    if (at.has(value)) {
      const [first, second] = [at.get(value), i].map((row) => quoted((there.cells?.[row] ?? entryText(there, row)).trim()));
      const where = `${names[places[0]]} (rows ${at.get(value) + 1} and ${i + 1}${cells ? " below the header" : ""})`;
      refuse("DUPLICATE_KEY", `The table has ${first === second ? `${first} twice in ${where}` : `${first} and ${second}, which are one key, in ${where}`}; each key may occur once.`, { column: names[places[0]], key: written(there, i), id: "patworks:data:DuplicateKey" });
    }
    at.set(value, i);
  }
  // The same text always matches, also of times that a script gave other words for.
  if (byMoment) for (let i = 0; i < rows; i++) if (written(there, i) !== "" && !at.has(written(there, i))) at.set(written(there, i), i);
  // The rows by the number behind their entry and by how it is written, where a side has numbers.
  // (Ids are text; beside ids that were made of numbers, "10" is one.)
  const plain = (value) => (/^-?[1-9]\d{0,14}$|^0$/.test(value) ? Number(value) : NaN);
  const [sizes, theirNumbers] = [[own, there], [there, own]].map(([column, other]) => column.numbers?.values ?? (column.type === "number" ? column.values : wanted === "id" && other.numbers ? column.values.map(plain) : []));
  const namesOf = (numbers, side) => {
    const column = [own, there][side];
    const named = new Map(); // number: its names, each with its first row
    numbers.forEach((v, i) => {
      if (isMissing(v)) return;
      if (!named.has(v)) named.set(v, new Map());
      if (!named.get(v).has(written(column, i))) named.get(v).set(written(column, i), i);
    });
    return named;
  };
  const [here, inTable] = [sizes, theirNumbers].map(namesOf);
  const whole = (v) => (Number.isInteger(v) && here.get(v).size === 1 && inTable.get(v)?.size === 1 ? [...inTable.get(v).values()][0] : undefined);
  const positions = ids.map((_, i) => at.get(entry(own, i)) ?? (byMoment ? at.get(written(own, i)) : undefined) ?? whole(sizes[i]) ?? -1);
  const others = names.flatMap((_, j) => (j === places[0] ? [] : [j]));
  const table = others.length ? sampleTable(read(others), all).take(positions, ids) : null;
  // Labels on one side, numbers on the other, which have lost how they were written.
  const lossy = (column) => column.type === "number" && !column.label && !column.cells && !column.text;
  const coded = (column) => (column.type === "text" || column.label) && column.values.some((value, i) => /^\s*(\d+[.,]\d+|0\d+)\s*$/.test(value ?? "") && !Number.isInteger(column.numbers?.values[i]));
  const kinds = lossy(there) && coded(own) ? ["text", "numbers"] : lossy(own) && coded(there) ? ["numbers", "text"] : null;
  if (kinds) notes = [...notes, `${own.name} is ${kinds[0]} here and ${kinds[1]} in the table, where 1.10 is 1.1: if these are labels, make them the groups on both sides, or text.`];
  else if (positions.includes(-1) && [own, there].some((column) => column.type === "number" || column.numbers)) {
    // One number under two names, which neither side tells apart; the side that is text is read as numbers for this only.
    const amounts = [own, there].map((column) => column.numbers?.values ?? (column.type === "number" ? column.values : column.values.map((_, i) => amountOf(written(column, i)))));
    const [ours, its] = amounts.map(namesOf);
    const twice = positions.findIndex((row, i) => row < 0 && its.has(amounts[0][i]) && ![...its.get(amounts[0][i]).keys()].some((name) => ours.get(amounts[0][i]).has(name)));
    if (twice >= 0) notes = [...notes, `${own.name} "${written(own, twice)}" here and "${[...its.get(amounts[0][twice]).keys()][0]}" in the table are one number, written in two ways. As labels they are not matched: if they are one, ${own.label && own.numbers ? "join before withGroups(), or " : ""}write them alike.`];
  }
  return { table, lost: ids.filter((_, i) => positions[i] < 0), notes };
}

/**
 * The tables of several datasets, one under the other: [{ table (or null),
 * rows }] and the ids of all rows. Columns by name, the first dataset's
 * order, then the new ones; missing where a dataset has no such column. A
 * column stays what it is when all agree (one without any entry agrees with
 * all); otherwise, and for times with and without a zone, it becomes text.
 * Whole numbers that do not know how they were written take the words of the
 * other datasets for them. Gives { table, notes }: the columns in which one
 * number is written in two ways, or that lost how their numbers were written,
 * but not that of the groups (`groupName`).
 */
export function stackTables(parts, ids, groupName) {
  const names = [...new Set(parts.flatMap(({ table }) => table?.names ?? []))];
  if (!names.length) return { table: null, notes: [] };
  const columns = names.map((name) => {
    const pieces = parts.map(({ table, rows }) => ({ rows, column: table?.columns.find((column) => column.name === name) ?? null }));
    const present = pieces.flatMap(({ column }) => (column ? [column] : []));
    const units = [...new Set(present.map((column) => column.unit).filter((unit) => unit !== ""))];
    if (units.length > 1) throw new SampleError("UNIT_MISMATCH", `${name} is in ${units.map((unit) => `"${unit}"`).join(" and in ")}: bring it to one unit first, or leave it out with withoutSamples("${name}").`, { column: name, units });
    const filled = present.filter((column) => column.values.some((value) => !isMissing(value)));
    const kinds = new Set(filled.map((column) => column.type + (column.zone ?? "")));
    const { type, zone } = kinds.size > 1 ? { type: "text" } : (filled[0] ?? present[0]);
    const values = [];
    // (Numbers with decimals that do not say how they were written leave none for the others.)
    const text = type === "time" || (type === "number" && present.some((column) => column.text) && present.every((column) => column.text || column.values.every((v) => isMissing(v) || Number.isInteger(v)))) ? [] : null;
    const entries = type === "number" && text ? entriesTogether(present) : null;
    for (const { column, rows } of pieces) {
      const own = column && entries?.[present.indexOf(column)];
      for (let i = 0; i < rows; i++) {
        const missing = !column || isMissing(column.values[i]);
        values.push(missing ? (type === "text" ? null : NaN) : type === "text" ? entryText(column, i) : column.values[i]);
        text?.push(missing ? "" : (own?.[i] ?? entryText(column, i)));
      }
    }
    return frozenColumn({ name, type, unit: units[0] ?? "", values, text, zone });
  });
  const notes = columns.flatMap(({ name, type, values, text }) => {
    if (type !== "number" || name === groupName) return [];
    if (text) return numberTwice(name, values, text) ?? [];
    const known = parts.flatMap(({ table }) => table?.columns.filter((column) => column.name === name && column.text) ?? []);
    const lost = known.flatMap((column) => column.text.filter((entry, i) => !isMissing(column.values[i]) && entry !== String(column.values[i])));
    return lost.length ? [`${name} no longer knows how its numbers were written ("${lost[0]}" is ${Number(lost[0])}), because one of the datasets has decimals and does not say how they were written. If they are labels, make them the groups of each dataset before stacking, with withGroups().`] : [];
  });
  return { table: new SampleTable(ids, columns), notes };
}

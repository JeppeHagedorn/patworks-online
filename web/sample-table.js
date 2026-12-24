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
// enough: the others would be put around it. No list of forms is complete, so
// makeSplits() says by itself when it went by text. (No lookbehind: older Safari.)
// 05/03/2026 anywhere in an entry, 5/3/26 anywhere, 28.11. at its start
const DAY_OR_MONTH = /(^|\D)\d{1,2}[./-]\d{1,2}[./-]\d{4}(\D|$)|(^|\D)\d{1,2}\/\d{1,2}\/\d{2}(\D|$)|^(0?[1-9]|[12]\d|3[01])\. ?(0?[1-9]|1[0-2])\.(\s|$)/;
// 5.3.26 and 5-3-26 at its start, unless another entry (1-10-2) shows that these are codes
const THREE = /^\d{1,2}([.-])\d{1,2}\1(\d+)(\D|$)/;
const DAY_MONTH = /^\d{1,2}[/-]\d{1,2}$/;
// 31012026 (tested where every entry is one)
const PACKED = /^((0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])|(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01]))(19|20)\d\d$/;
// The names of months, accents taken off: English with its short forms, then
// German, French, Italian, Spanish, Portuguese, Dutch and Scandinavian ones,
// whole (their short forms only between a day and a year: "set" and "out" are words).
const MONTH = "jan(?:uary?)?|feb(?:ruary?)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?";
const OTHER_MONTH =
  "januari?|janner|janvier|gennaio|enero|janeiro|februari?|feber|fevrier|febbraio|febrero|fevereiro|marz|maerz|maart|marts?|marzo|marco|avril|aprile|abril|mai|mei|maj|maggio|mayo|maio|juni|juin|giugno|junio|junho|juli|juillet|luglio|julio|julho|" +
  "augustus|augusti|aout|agosto|septembre|settembre|septiembre|setiembre|setembro|octobre|ottobre|octubre|outubro|novembre|noviembre|novembro|desember|decembre|dicembre|diciembre|dezembro";
const SHORT_MONTH = "janv|gen|ene|fevr?|mrz|mrt|avr|abr|mag|giu|lug|juil|ago|sett?|out|ott|dic|des";
const GAP = "[-./, ]*";
const YEAR = "(?:19|20)\\d\\d";
const DAY = `\\d(?:st|nd|rd|th|er|e|[ºª°])?${GAP}(?:(?:of|de|den|the)[-./ ]+)?`;
const NAMED_MONTH = new RegExp(
  `${DAY}(?:${MONTH}|${OTHER_MONTH})(?:\\P{L}|$)|(?:^|\\P{L})(?:${MONTH})${GAP}(?:the )?(?:\\d{1,2}|${YEAR})(?:\\D|$)|(?:^|\\P{L})(?:${OTHER_MONTH})${GAP}(?:\\d{1,2}[-./, ]+)?${YEAR}(?:\\D|$)|${DAY}(?:${SHORT_MONTH})${GAP}(?:del? )?${YEAR}(?:\\D|$)`,
  "iu",
);
const ONLY_NAME = new RegExp(`^(${MONTH}|${OTHER_MONTH}|(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?)\\.?$`, "i");
const HALF_DAY = /\d\s*[ap]\.?m\.?(\P{L}|$)/iu;
// Dates that natural order gets right (2026-01-31, 2026-1-5, 20260131) and hours, when every entry begins with one
const YEAR_FIRST = /^(\d{4}([-./])\d{1,2}\2\d{1,2}|(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01]))(\D|$)/;
const HOUR = /^\d{1,2}:\d\d(\D|$)/;
// 12/2025, Q4 2025, KW 50/2025; Q4 25 only as an order in time ("W1-10" is a code too)
const PERIOD = /^((q|h|kw|cw|wk?|week|quarter)[. ]*\d{1,2}[-./ ]+|(0?[1-9]|1[0-2])[-/ ])(19|20)\d\d$/i;
const SHORT_PERIOD = /^(?:q|kw|cw|wk|week|quarter)[. ]*\d{1,2}[-./' ]+(\d\d)$/i;
const MONTH_YEAR = /^(0?[1-9]|1[0-2])\.(19|20)\d\d$/;
const YEAR_MONTH = /^(19|20)\d\d\.(0?[1-9]|1[0-2])$/;
const QUANTITY = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?)(\s*)(\D*)$/i;
const CLOCK = [/^ms$/, /^s(ec(ond)?s?)?$/, /^min(ute)?s?$/, /^h(rs?|ours?)?$/, /^d(ays?)?$/, /^w(ks?|eeks?)?$/, /^months?$/, /^y(rs?|ears?)?$/];

// Units that hold the same quantity: "mg" and "g", "ml" and "L", "ppm" and "%". Any other word behind a number is a unit of its own.
const PREFIXED = /^(da|[fpnuµμmcdhkKMGT])?(mol|Pa|bar|Hz|eV|[glLmMVWJAN])$/;
const UNIT_WORD = /^(nano|micro|milli|centi|kilo)?(gram|lit(?:er|re)|met(?:er|re))s?$/i;
const WORD_PREFIX = { nano: "n", micro: "u", milli: "m", centi: "c", kilo: "k" };
const OTHER_UNITS = [
  ["lb", /^(lbs?|pounds?)$/i, "g"], ["oz", /^(oz|ounces?)$/i, "g"], ["t", /^(t|tons?|tonnes?)$/, "g"],
  ["%", /^(%|percent)$/i, "share"], ["\u2030", /^\u2030$/, "share"], ["ppm", /^ppm$/i, "share"], ["ppb", /^ppb$/i, "share"], ["ppt", /^ppt$/i, "share"],
  ["\u00b0C", /^(\u00b0 ?|deg ?)C$/i, "K"], ["\u00b0F", /^(\u00b0 ?|deg ?)F$/i, "K"], ["K", /^K$/, "K"],
  ["psi", /^psi$/i, "Pa"], ["atm", /^atm$/i, "Pa"], ["torr", /^(torr|mmhg)$/i, "Pa"],
];

const quoted = (value) => `"${value}"`;

/**
 * The year in an entry, or null: the one it begins with, else the last ("Plot
 * 1900 Maize 2020"). When names count too (not `time`), only one behind
 * another number, as in "12/2025".
 */
function yearIn(value, time) {
  const m = /^()((?:19|20)\d\d)(?:\D|$)/.exec(value) ?? /^(.*\D)((?:19|20)\d\d)(?:\D|$)/s.exec(value);
  if (m) return time || /\d/.test(m[1]) ? Number(m[2]) : null;
  const short = time && SHORT_PERIOD.exec(value);
  return short ? 2000 + Number(short[1]) : null;
}

/** The first two entries of `sorted` whose years go back, or null; `year`: the year of an entry, or null. */
function yearsBack(sorted, year) {
  let last = null;
  for (const value of sorted) {
    const now = year(value);
    if (now === null) continue;
    if (last && now < last.now) return [last.value, value];
    last = { value, now };
  }
  return null;
}

/** A unit as { unit: one for "h" and "hours" or "l" and "L", kind: one for "mg" and "g" (null: not a known unit), clock: which unit of time, or -1 }. */
function unitOf(written) {
  const text = written.trim().replace(/\.$/, "");
  const parts = text.split("/");
  if (parts.length > 1) {
    const units = parts.map(unitOf);
    return { unit: units.map(({ unit }) => unit).join("/"), kind: units.some(({ kind }) => kind) ? units.map(({ kind, unit }) => kind ?? unit).join("/") : null, clock: -1 };
  }
  const clock = CLOCK.findIndex((pattern) => pattern.test(text.toLowerCase()));
  if (clock >= 0) return { unit: `time ${clock}`, kind: "time", clock };
  const word = UNIT_WORD.exec(text);
  const m = PREFIXED.exec(word ? (WORD_PREFIX[word[1]?.toLowerCase()] ?? "") + word[2][0].toLowerCase() : text);
  if (m) {
    const base = m[2] === "L" ? "l" : m[2];
    return { unit: (m[1] ?? "").replace(/[µμ]/, "u").replace("K", "k") + base, kind: base === "bar" ? "Pa" : base, clock };
  }
  const other = OTHER_UNITS.find(([, pattern]) => pattern.test(text));
  return other ? { unit: other[0], kind: other[2], clock } : { unit: text, kind: null, clock };
}

/** "0.25 h" as { value, size: 0.25, number: "0.25", apart (a space before the unit), and what unitOf() gives }; null when it is no number with a unit or without one. `plain`: the entry as plainNumbers() gives it. */
function quantity(value, plain = value) {
  const m = QUANTITY.exec(plain);
  if (!m) return null;
  const number = m[1].replace(",", ".").replace("+", "");
  return { value, size: Number(number), number, apart: m[2] !== "" && m[3] !== "", ...unitOf(m[3]) };
}

/**
 * Entries with the numbers they begin with in one form: a minus sign for a
 * dash, no marks between thousands. Which mark that is, one entry can say for
 * all: "1,234.5" and "1,234,567" the comma, "1.234,5" the point; a space or
 * an apostrophe always. Null when another entry then contradicts it ("0,5").
 */
function plainNumbers(values) {
  let out = values.map((value) => value.replace(/^[\u2212\u2012\u2013\ufe63\uff0d](?=[\d.,])/, "-").replace(/^[+-]?\d{1,3}([ '\u2019\u00a0\u2009\u202f])\d{3}(?:\1\d{3})*(?!\d)/, (number) => number.replace(/[^\d+-]/g, "")));
  const some = (pattern) => out.some((value) => pattern.test(value));
  const comma = some(/^[+-]?\d{1,3}((,\d{3})+\.\d|(,\d{3}){2,}(?![\d,]))/);
  const point = some(/^[+-]?\d{1,3}(\.\d{3})+,\d/);
  if (comma) out = out.map((value) => value.replace(/^[+-]?\d{1,3}(,\d{3})+(?![\d,])/, (number) => number.replaceAll(",", "")));
  if (point) out = out.map((value) => value.replace(/^[+-]?\d{1,3}(\.\d{3})+(?![\d.])/, (number) => number.replaceAll(".", "")));
  return (comma && !point && some(/^[+-]?\d*,\d/)) || (point && !comma && some(/^[+-]?\d*\.\d/)) ? null : out;
}

/** Why text cannot be put in order, or null; `natural` compares two entries, `time`: the order is one in time, so that names with years are none. */
function noOrder(written, natural, time) {
  const values = written.map((value) => value.normalize("NFD").replace(/\p{M}/gu, ""));
  const such = (test) => {
    const at = values.findIndex(test);
    return at < 0 ? undefined : written[at];
  };
  const has = (pattern) => such((value) => pattern.test(value));
  const codes = values.some((value) => ![undefined, 2, 4].includes(THREE.exec(value)?.[2].length));
  const date =
    has(DAY_OR_MONTH) ??
    (codes ? undefined : such((value) => THREE.exec(value)?.[2].length === 2)) ??
    (values.every((value) => PACKED.test(value)) && !values.every((value) => YEAR_FIRST.test(value)) ? written[0] : undefined) ??
    (time && values.every((value) => DAY_MONTH.test(value)) && has(/\/|^0\d-|-0\d$/) ? written[0] : undefined);
  if (date !== undefined) return `entries such as ${quoted(date)} do not say which number is the day (write 2026-01-31)`;
  const month = has(NAMED_MONTH);
  if (month !== undefined) return `entries such as ${quoted(month)} hold the name of a month (write 2026-01-31)`;
  if (values.every((value) => ONLY_NAME.test(value))) return `the entries are names of months or days, such as ${quoted(written[0])} (write 2026-01-31)`;
  const half = has(HALF_DAY);
  if (half !== undefined) return `entries such as ${quoted(half)} are hours with AM or PM (write 14:05, or 2026-01-31 14:05)`;
  for (const [what, pattern, alike] of [["dates", YEAR_FIRST, YEAR_FIRST], ["dates", PERIOD, new RegExp(YEAR)], ["hours", HOUR, /^\d+:\d/]]) {
    const one = has(pattern);
    const other = such((value) => !alike.test(value));
    if (one !== undefined && other !== undefined) return `some entries are ${what} (${quoted(one)}) and some are not (${quoted(other)})`;
  }
  const marks = new Map(values.map((value) => [YEAR_FIRST.exec(value)?.[2] ?? "", value]));
  if (marks.size > 1) return `the dates are written in several ways (${[...marks.values()].slice(0, 2).map(quoted).join(", ")})`;
  const zoned = values.find((value) => readTime(value)?.zone === "given");
  const bare = values.find((value) => readTime(value)?.zone !== "given");
  if (zoned !== undefined && bare !== undefined) return "some entries have a time zone and some have none";
  const sorted = written.slice().sort(natural);
  const months = values.every((value) => MONTH_YEAR.test(value));
  const plain = plainNumbers(sorted) ?? sorted;
  const amounts = new Map(sorted.map((value, i) => [value, quantity(value, plain[i])]));
  const back = yearsBack(sorted, (value) => (!months && amounts.get(value) ? null : yearIn(value, time)));
  if (back) return `${quoted(back[0])} would come before ${quoted(back[1])}, against their years (write the year first: 2025-12, 2025-Q4)`;
  // Numbers: "0.25 h" would come after "0.5 h". Numbers in one unit throughout are left to byValue().
  const numbers = sorted.map((value) => amounts.get(value)).filter(Boolean);
  const units = new Map(numbers.map((number) => [number.unit, number]));
  const several = (list) => `the numbers are in several units (${list.slice(0, 2).map(({ value }) => quoted(value)).join(", ")})`;
  if (units.size > 1 && numbers.every(({ clock }) => clock >= 0)) return several([...units.values()]);
  for (const { kind } of units.values()) {
    const alike = [...units.values()].filter((number) => kind !== null && kind !== "time" && number.kind === kind);
    if (alike.length > 1) return several(alike);
  }
  if (units.size > 1 || numbers.length < sorted.length) {
    /** The first number that stands behind a larger one of its unit. */
    const wrong = (unitFor) => {
      const largest = new Map();
      return numbers.find((number) => {
        const before = largest.get(unitFor(number)) ?? number.size;
        largest.set(unitFor(number), Math.max(before, number.size));
        return before > number.size;
      });
    };
    const other = sorted.find((value) => !amounts.get(value));
    const one = wrong(({ unit }) => unit);
    if (one) return other === undefined ? several([...units.values()]) : `some entries are numbers (${quoted(one.value)}) and some are not (${quoted(other)})`;
    // "0.5 h" and "0.25": a number without its unit is taken to have that of the others.
    const [known, ...more] = [...units.values()].filter(({ unit }) => unit !== "");
    if (units.has("") && known?.kind && !more.length && wrong(() => "")) return `some entries have a unit (${quoted(known.value)}) and some have none (${quoted(units.get("").value)})`;
  }
  return null;
}

/**
 * The sizes of text that is numbers throughout, all in one unit or none; null
 * for other text. Throws `refuse` where 1,200 beside 900 may be either, and
 * where 1.10 beside 1.9 may be the lot behind it.
 */
function byValue(values, natural, refuse) {
  const plain = plainNumbers(values);
  if (!plain) throw refuse("the comma and the point are decimal marks in some entries and part thousands in others");
  const numbers = values.map((value, i) => quantity(value, plain[i]));
  if (!numbers.every((number) => number && number.unit === numbers[0].unit)) return null;
  if (values.every((value) => YEAR_MONTH.test(value))) return null; // 2025.9, 2025.10
  const commas = values.filter((_, i) => plain[i].includes(","));
  if (commas.length && plain.every((value) => !value.includes(",") || /^[+-]?[1-9]\d{0,2},\d{3}(\D|$)/.test(value))) {
    const thousands = plain.map((value, i) => numbers[i].size * (value.includes(",") ? 1000 : 1));
    const rows = values.map((_, i) => i).sort((a, b) => numbers[a].size - numbers[b].size);
    if (rows.some((row, k) => k > 0 && thousands[rows[k - 1]] > thousands[row])) throw refuse(`entries such as ${quoted(commas[0])} do not say whether the comma is a decimal mark`);
  }
  const label = likeLabels(numbers);
  if (label) {
    const sorted = numbers.slice().sort((a, b) => natural(a.value, b.value));
    if (sorted.some(({ size }, k) => k > 0 && sorted[k - 1].size > size)) throw refuse(`${quoted(label[0])} beside ${quoted(label[1])} may be a label or a number (write L${label[0]} for a label, and numbers with equally many decimals)`);
  }
  return numbers.map(({ size }) => size);
}

/**
 * Two entries that show that numbers may be labels counted up behind a point
 * (lots 1.9, 1.10), or null: one number written in two ways, or a last zero
 * where another entry has fewer decimals. Not with an exponent, a minus sign,
 * a unit of time or a unit behind a space.
 */
function likeLabels(numbers) {
  if (numbers.some(({ number, size, clock, apart }) => clock >= 0 || apart || size < 0 || !/^\d+(\.\d+)?$/.test(number))) return null;
  const seen = new Map();
  for (const one of numbers) {
    const other = seen.get(one.size);
    if (other && other.number !== one.number) return one.number.length > other.number.length ? [one.value, other.value] : [other.value, one.value];
    seen.set(one.size, one);
  }
  const decimals = numbers.map(({ number }) => number.split(".")[1] ?? "");
  if (decimals.some((text) => /^0\d/.test(text))) return null; // 1.05: decimals
  const fewest = decimals.reduce((least, { length }) => (length ? Math.min(least, length) : least), Infinity);
  const zero = decimals.findIndex((text) => text.length > fewest && text.endsWith("0"));
  return zero < 0 ? null : [numbers[zero].value, numbers[decimals.findIndex((text) => text.length === fewest)].value];
}

/** Why numbers are no order in time, or null: 12.2025 and 1.2026, 2025.9 and 2025.11, or 31012026, read as numbers. */
function noTime(values) {
  const all = (text, pattern) => values.every((v) => Number(text(v)) === v && pattern.test(text(v)));
  const month = (v) => v.toFixed(4);
  const day = (v) => String(v).padStart(8, "0");
  const back = all(month, MONTH_YEAR) ? yearsBack(values.slice().sort((a, b) => a - b), (v) => Number(month(v).slice(-4))) : null;
  if (back) return `entries such as ${month(back[0])} and ${month(back[1])} are a month and a year (write 2025-12)`;
  if (all(String, YEAR_MONTH)) {
    // 2025.10 is the number 2025.1, before 2025.9; 2025.01 to 2025.12 are in order.
    const early = values.find((v) => /\.[2-9]$/.test(String(v)) && values.some((w) => Math.floor(w) === Math.floor(v) && /\.1\d?$/.test(String(w))));
    if (early !== undefined) return `entries such as ${early} are a year and a month, and October, 2025.10, is the number 2025.1 (write 2025-09)`;
  }
  return all(day, PACKED) && !all(day, YEAR_FIRST) && new Set(values).size > 1 ? `entries such as ${day(values[0])} do not say which number is the day (write 2026-01-31)` : null;
}

/**
 * Two of the numbers `values`, first the smaller, that go back in time if they
 * are days with a year of two digits behind them (281125, 50126), or null.
 * Numbers that may as well have the year in front (251128: in order) are read
 * the way that puts them in fewer years.
 */
export function shortDays(values) {
  if (!values.every((v) => Number.isInteger(v) && v >= 10000 && v <= 999999)) return null;
  const parts = values.map((v) => [Math.floor(v / 10000), Math.floor(v / 100) % 100, v % 100]);
  /** How many years the entries reach over, read with the day, month and year at these places; Infinity when one is no day. */
  const reach = (d, m, y) => {
    if (!parts.every((part) => part[d] >= 1 && part[d] <= 31 && part[m] >= 1 && part[m] <= 12)) return Infinity;
    const years = [...new Set(parts.map((part) => part[y]))].sort((a, b) => a - b);
    return years.at(-1) - years[0];
  };
  const inOrder = reach(2, 1, 0);
  const rows = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  for (const [d, m] of [[0, 1], [1, 0]]) {
    if (reach(d, m, 2) === Infinity || reach(d, m, 2) >= inOrder) continue;
    const at = parts.map((part) => part[2] * 10000 + part[m] * 100 + part[d]);
    const back = rows.findIndex((row, k) => k > 0 && at[rows[k - 1]] > at[row]);
    if (back > 0) return [values[rows[back - 1]], values[rows[back]]];
  }
  return null;
}

/**
 * The order of a column without missing entries, as { rows, equal }: the
 * positions of the rows, and whether two of them are equal in it. Numbers and
 * times go by value, text in natural order ("R2" before "R10", whatever the
 * language of the device), or by value when it is numbers or moments
 * throughout. Equal entries ("2 h", "2 hours") keep the order of the rows.
 * INVALID_ORDER for text with dates or times that this order gets wrong;
 * `time`: the order is to be one in time, not one of names, so more is refused.
 */
export function orderOf({ name, type, values }, time = false) {
  const refuse = (kind, why) => new SampleError("INVALID_ORDER", `${name} ${kind}: ${why}, so they cannot be put in order.`, { column: name });
  const by = (compare) => ({ rows: values.map((_, i) => i).sort((a, b) => compare(a, b) || a - b), equal: (a, b) => compare(a, b) === 0 });
  if (type !== "text") {
    const why = time && type === "number" ? noTime(values) : null;
    if (why) throw refuse("holds numbers", why);
    return by((a, b) => values[a] - values[b]);
  }
  // Text of a script that is dates and times throughout goes by the moment.
  const times = values.map(readTime);
  if (times.every(Boolean) && new Set(times.map(({ zone }) => zone)).size === 1) return by((a, b) => times[a].at - times[b].at);
  const natural = new Intl.Collator("en", { numeric: true }).compare;
  const why = noOrder(values, natural, time);
  if (why) throw refuse("is text", why);
  const sizes = byValue(values, natural, (what) => refuse("is text", what));
  // (Whole numbers too long for a number differ as text only.)
  return by((a, b) => (sizes && (sizes[a] - sizes[b] || Math.abs(sizes[a]) <= Number.MAX_SAFE_INTEGER) ? sizes[a] - sizes[b] : natural(values[a], values[b])));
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
  const unlike = [];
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
  if (own.type === "text" && there.type === "number" && own.values.some((value) => /^\s*\d+[.,]\d+\s*$/.test(value ?? ""))) {
    unlike.push(`${own.name} is text here and numbers in the table, where 1.10 is 1.1: if these are labels, give the table with labels too (as its groups, or as text).`);
  }
  const positions = ids.map((_, i) => at.get(entry(own, i)) ?? -1);
  const others = names.flatMap((_, j) => (j === places[0] ? [] : [j]));
  const table = others.length ? sampleTable(read(others), all).take(positions, ids) : null;
  return { table, lost: ids.filter((_, i) => positions[i] < 0), notes: [...notes, ...unlike] };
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

// The performance of a finished method (pw.assessMethodPerformance): a study
// table read into one result per report, the criteria and the conclusion.
// patworks.js loads this file with the first call; the engine
// (method_performance.rs, in the module of the later families) has the
// arithmetic. Port of PATworks' +validation/assessMethodPerformance.m and
// prepareStudy.m. No DOM.

import { detectDelimiter, isMissing, markOfColumns, numberParser, textColumns } from "./csv.js";

const NUMBERS = ["Result", "Reference", "Signal"];
const FACTORS = ["Preparation", "Day", "Analyst", "Instrument", "Lab"];
const ROLES = ["validation", "low-level", "blank", "system-check"];
const SCOPES = ["scan", "repeatability", "intermediate", "reproducibility"];
/** The columns that a study may have; every other one is only kept. */
const COLUMNS = [...NUMBERS, "Role", "Condition", "ReportID", "ScanID", "Level", "Lab", "Day", "Analyst", "Instrument", "Preparation"];
/** Columns that say what was measured, not which results are independent of each other. */
const NO_UNIT = ["Result", "Reference", "Signal", "Role", "Level", "Condition"];
/** A heading as it is said aloud: "report_id" and "Report ID" are nearly ReportID. */
const spoken = (name) => name.toLowerCase().replace(/[\s_-]+/g, "");
/** What a column is called in the results. */
const field = (name) => name[0].toLowerCase() + name.slice(1).replace(/ID$/, "Id");
const FIELDS = new Map([...COLUMNS, "IndependentID"].map((name) => [name, field(name)]));

const CODES = {
  Input: "INVALID_INPUT", Result: "INVALID_STUDY", Numeric: "INVALID_STUDY", Role: "INVALID_STUDY", MixedReport: "INVALID_STUDY", Identity: "INVALID_STUDY", Mapping: "INVALID_STUDY",
  ScanID: "DUPLICATE_ID", Unit: "INVALID_OPTION", Limit: "INVALID_OPTION", Simulations: "INVALID_OPTION",
};
const LIMITS = ["errorLimit", "projectedErrorLimit", "biasLimit", "precisionLimit", "linearityLimit", "checkLimit"];
const RANGES = ["slopeLimits", "interceptLimits"];
const DEFAULTS = {
  units: "result units", signalUnits: "signal units", columnMap: {}, independentUnit: "", scansPerResult: 1, precisionByLevel: false, scope: "repeatability",
  confidence: 0.95, coverage: 0.95, numSimulations: 200, seed: 150,
  errorLimit: NaN, projectedErrorLimit: NaN, biasLimit: NaN, precisionLimit: NaN, linearityLimit: NaN, checkLimit: NaN,
  varianceRatio: NaN, slopeLimits: [NaN, NaN], interceptLimits: [NaN, NaN],
};

const WITHIN = "within criterion";
const OUTSIDE = "outside criterion";
const UNCLEAR = "insufficient evidence";

export function functions({ Dataset, PatworksError, engine, onlyOptions, shown, sprintfG }) {
  const NAME = "assessMethodPerformance()";
  const fail = (id, message, details) => new PatworksError(CODES[id], message, { ...details, id: `patworks:validation:${id}` });

  /** Names for a message; of many the first. */
  const listed = (names) => { const all = [...names]; return all.slice(0, 15).join(", ") + (all.length > 15 ? ` and ${all.length - 15} more` : ""); };

  // ------------------------------------------------------------------ options

  function resolveOptions(options) {
    onlyOptions(NAME, options, Object.keys(DEFAULTS), ["precisionByLevel"]);
    const o = { ...DEFAULTS };
    for (const [key, value] of Object.entries(options)) if (value !== undefined) o[key] = value;
    const wrong = (key, what) => new PatworksError("INVALID_OPTION", `${key} of ${NAME} must be ${what}; got ${Array.isArray(o[key]) ? JSON.stringify(o[key]) : shown(o[key])}.`);
    for (const key of ["units", "signalUnits", "independentUnit"]) if (typeof o[key] !== "string") throw wrong(key, "text");
    if (!SCOPES.includes(o.scope)) throw wrong("scope", SCOPES.map((s) => `"${s}"`).join(", "));
    for (const key of ["confidence", "coverage"]) if (typeof o[key] !== "number" || !(o[key] > 0 && o[key] < 1)) throw wrong(key, "a number between 0 and 1");
    if (!Number.isSafeInteger(o.scansPerResult) || o.scansPerResult < 1) throw wrong("scansPerResult", "a whole number of at least 1");
    if (!Number.isSafeInteger(o.numSimulations) || o.numSimulations < 0) throw wrong("numSimulations", "a whole number of at least 0");
    if (!Number.isInteger(o.seed) || o.seed < 0 || o.seed > 4294967295) throw wrong("seed", "a whole number from 0 to 4294967295");
    // null, as JSON has it: no limit.
    for (const key of [...LIMITS, "varianceRatio"]) if (typeof (o[key] ??= NaN) !== "number") throw wrong(key, "a number, or NaN for none");
    for (const key of RANGES) {
      const pair = ArrayBuffer.isView(o[key]) || Array.isArray(o[key]) ? Array.from(o[key], (v) => v ?? NaN) : [];
      if (pair.length !== 2 || !pair.every((v) => typeof v === "number")) throw wrong(key, "two numbers, [lowest, highest], or [NaN, NaN] for none");
      o[key] = pair;
    }
    if (o.numSimulations === 1) throw fail("Simulations", `numSimulations of ${NAME} must be 0, for no intervals of the precision, or at least 2.`);
    for (const key of LIMITS) if (o[key] < 0 || o[key] === Infinity) throw fail("Limit", `${key} of ${NAME} must be a finite number of at least 0, or NaN for none; got ${o[key]}.`);
    if (o.varianceRatio <= 0 || o.varianceRatio === Infinity) throw fail("Limit", `varianceRatio of ${NAME} must be a finite number above 0, or NaN for no Deming line; got ${o.varianceRatio}.`);
    for (const key of RANGES) {
      const [low, high] = o[key];
      if (!o[key].every(Number.isNaN) && !(Number.isFinite(low) && Number.isFinite(high) && low <= high)) throw fail("Limit", `${key} of ${NAME} must be two finite numbers, the lower first, or [NaN, NaN] for none; got [${o[key].join(", ")}].`);
    }
    return o;
  }

  // -------------------------------------------------------------------- study

  /** A study as Map(column => one entry per row): from an object of columns, a list of rows, or the text of a CSV file (then every entry is text, null where there is none; `absent` has the word, "NA" or the like, that a column writes for none, and `separator` is what stands between the columns). */
  function columnsOf(study) {
    const wanted = "Give the study as columns ({ Result: [...], Reference: [...] }), as a list of rows, or as the text of a CSV file";
    const refuse = (why) => fail("Input", `${wanted}${why}.`);
    if (typeof study === "string") {
      if (!/[\r\n]/.test(study.trim())) throw refuse(`; ${shown(study.slice(0, 60))} is no table. A name of a file is not enough: in the Script cell, files["study.csv"] is its text`);
      try {
        const [columns, absent] = [new Map(), new Map()];
        for (const { name, cells } of textColumns(study)) {
          const values = cells.map((cell) => (isMissing(cell) ? null : cell.trim().normalize("NFC")));
          columns.set(name, values);
          absent.set(values, cells.find((cell) => isMissing(cell) && cell.trim()));
        }
        return { columns, text: true, absent, separator: detectDelimiter(study) };
      } catch (error) {
        if (!error.code) throw error;
        throw new PatworksError(error.code, error.message, { ...error.details, id: "patworks:validation:Input" });
      }
    }
    if (study instanceof Dataset) throw refuse(", not as a dataset of spectra: the results of the method are one column of it, their reference values another");
    if (study instanceof ArrayBuffer || ArrayBuffer.isView(study)) throw refuse(", not as bytes: save a workbook as CSV first");
    if (Array.isArray(study)) {
      const odd = study.findIndex((row) => !row || typeof row !== "object" || Array.isArray(row) || ArrayBuffer.isView(row));
      if (odd >= 0) throw refuse(`; row ${odd + 1} of the list is ${shown(study[odd])}, not { Result: ..., Reference: ... }`);
      const names = new Set();
      for (const row of study) for (const name of Object.keys(row)) names.add(name);
      return { columns: new Map([...names].map((name) => [name, study.map((row) => (Object.hasOwn(row, name) ? row[name] : null))])) };
    }
    if (!study || typeof study !== "object") throw refuse(`; got ${shown(study)}`);
    const columns = new Map();
    for (const [name, values] of Object.entries(study)) {
      if (!Array.isArray(values) && !(ArrayBuffer.isView(values) && !(values instanceof DataView))) throw refuse(`; the column ${name} is ${shown(values)}, not a list with one entry per row`);
      columns.set(name, Array.from(values));
    }
    const sizes = new Set([...columns.values()].map((values) => values.length));
    if (sizes.size > 1) throw refuse(`: every column has one entry per row; here ${[...columns].slice(0, 6).map(([name, { length }]) => `${name} has ${length}`).join(", ")}`);
    return { columns };
  }

  /** The columns under PATworks' names (its ColumnMap: { its name: yours }), in their order. */
  function renamed(columns, map) {
    if (!map || typeof map !== "object" || Array.isArray(map)) throw fail("Mapping", `columnMap of ${NAME} must be an object such as { Result: "PAT" }: the name here, then yours; got ${shown(map)}.`);
    const entries = Object.entries(map);
    const unknown = entries.find(([name]) => !COLUMNS.includes(name));
    if (unknown) throw fail("Mapping", `columnMap of ${NAME}: "${unknown[0]}" is no column that is read. They are ${COLUMNS.join(", ")}.`);
    const to = new Map();
    for (const [name, own] of entries) {
      if (typeof own !== "string" || !columns.has(own)) throw fail("Mapping", `columnMap of ${NAME}: ${name} is to be read from ${shown(own)}, which the study does not have. Its columns are ${listed(columns.keys())}.`);
      if (to.has(own)) throw fail("Mapping", `columnMap of ${NAME} gives "${own}" for both ${to.get(own)} and ${name}; one column has one meaning.`);
      to.set(own, name);
    }
    const out = new Map();
    for (const [own, values] of columns) {
      const name = to.get(own) ?? own;
      if (out.has(name)) throw fail("Mapping", `With this columnMap the study has two columns ${name}: rename the one that is not meant.`);
      out.set(name, values);
    }
    return out;
  }

  /** A column of numbers; NaN where there is none. `commas`: they separate the columns of the file. */
  function numbersOf(values, name, parse, commas) {
    return values.map((value, i) => {
      if (value === null || value === undefined) return NaN;
      const number = parse && typeof value === "string" ? parse(value) : value;
      if (typeof number !== "number" || Math.abs(number) === Infinity) {
        const why = commas ? "commas separate the columns of this file, so its decimal mark is the point; write thousands without a mark: 1200, not 1,200" : "some cells have a decimal point and some a decimal comma, or thousands are marked: write all alike";
        const mark = parse && typeof number !== "number" && /\d[.,]\d/.test(value) ? ` (${why})` : "";
        throw fail("Numeric", `${name} must hold one finite number in every row, or NaN where it is missing; row ${i + 1} has ${shown(value)}${mark}.`, { row: i + 1 });
      }
      return number;
    });
  }

  /**
   * "1.200" is 1.2 or twelve hundred: what is said of a file where every number with a mark has that form and was read as a decimal.
   * `columns`: { name, cells (text or null), values (as read) } of Result, Reference and Signal. Nothing is said where the other
   * number of a report, a whole one, is nearer to the decimal ("100;99.874"). The mark that is a decimal one between such separators
   * (a comma between semicolons, a point between commas) is doubted only where whole numbers are nearer to the thousands.
   */
  function maybeThousands(columns, separator) {
    const isMarked = (cell) => /[.,]/.test(cell ?? "");
    const marked = columns.flatMap(({ name, cells, values }) => cells.flatMap((cell, i) => (isMarked(cell) ? [{ name, cell, value: values[i] }] : [])));
    if (!marked.length || !marked.every(({ cell }) => /^[+-]?[1-9]\d{0,2}[.,]\d{3}$/.test(cell))) return [];
    const [{ name, cell, value }] = marked;
    /** 1 when a number with a mark is nearer to a whole one as thousands, -1 when as it was read; 0 without one. */
    const nearer = (number, whole) => Math.sign(Math.abs(Math.log(number / whole)) - Math.abs(Math.log((1000 * number) / whole))) || 0;
    const [result, reference] = columns;
    const reports = result.cells.reduce((sum, own, i) => {
      if (isMarked(own) === isMarked(reference.cells[i])) return sum;
      return sum + (isMarked(own) ? nearer(result.values[i], reference.values[i]) : nearer(reference.values[i], result.values[i]));
    }, 0);
    /** Whether the largest whole number of a column is nearer to the thousands of its smallest one with a mark. */
    const beside = ({ cells, values }) => {
      let [least, most] = [Infinity, 0];
      values.forEach((v, i) => {
        if (isMarked(cells[i])) least = Math.min(least, Math.abs(v));
        else if (v) most = Math.max(most, Math.abs(v));
      });
      return nearer(least, most) > 0;
    };
    const usual = cell.includes(".") ? separator === "," : separator === ";";
    if (reports < 0 || (reports === 0 && usual && !columns.some(beside))) return [];
    return [`${name} has "${cell}", which is read as ${value}. If the mark stands for thousands, write the numbers of this file without it: ${cell.replace(/[.,]/, "")}.`];
  }

  const digits17 = new Map();
  /** A number as text with 17 digits, as PATworks names an ID that is one. */
  function numberLabel(v) {
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    if (!digits17.has(v)) {
      if (digits17.size > 1e4) digits17.clear();
      digits17.set(v, sprintfG(v, 17));
    }
    return digits17.get(v);
  }

  /** A column of IDs as text; `gaps`: null where one is missing, else that is refused. */
  function labelsOf(values, name, gaps = false) {
    return values.map((value, i) => {
      const missing = value === null || value === undefined || Number.isNaN(value) || (value instanceof Date && Number.isNaN(value.getTime()));
      if (missing && gaps) return null;
      if (missing) throw fail("Identity", `${name} needs an ID in every row; row ${i + 1} has none.`, { row: i + 1 });
      if (typeof value === "string" ? value.trim() !== "" : typeof value === "boolean" || typeof value === "bigint" || Number.isFinite(value)) return typeof value === "number" ? numberLabel(value) : String(value);
      if (value instanceof Date) return value.toISOString();
      throw fail("Identity", `${name} takes a text or a finite number as ID; row ${i + 1} has ${typeof value === "string" ? `an empty text${gaps ? " (null is a missing ID)" : ""}` : shown(value)}.`, { row: i + 1 });
    });
  }

  /** Two labels of `columns` that are one number written in two ways, in words. */
  function writtenTwice(columns) {
    const found = [];
    for (const [name, labels] of columns) {
      const first = new Map();
      for (const label of new Set(labels)) {
        if (!/^[+-]?\d+([.,]\d*)?$/.test(label ?? "")) continue;
        const number = Number(label.replace(",", "."));
        if (first.has(number)) {
          found.push(`${name} has "${first.get(number)}" and "${label}", which count as two. If they are one, write them alike.`);
          break;
        }
        first.set(number, label);
      }
    }
    return found;
  }

  /** The study as `data` (Map of columns, one entry per row) and its `reports` (one row each, in the order of their first scan), as PATworks' prepareStudy. */
  function prepareStudy(study, o) {
    const { columns: given, text, absent = new Map(), separator } = columnsOf(study);
    const data = renamed(given, o.columnMap);
    const n = data.values().next().value?.length ?? 0;
    const supplied = new Set(data.keys());
    const nearly = (wanted) => [...supplied].find((name) => !COLUMNS.includes(name) && spoken(name) === spoken(wanted));
    if (!n || !data.has("Result")) {
      const near = nearly("Result");
      throw fail("Result", `The study needs at least one row and a column Result with the results of the method. ${n ? `It has ${listed(data.keys())}; name yours with columnMap: { Result: ${shown(near ?? "...")} }.` : "It has no rows."}`);
    }
    const unread = COLUMNS.filter((name) => !supplied.has(name) && nearly(name)).map((name) => `The column "${nearly(name)}" is not read as ${name}, as names must agree in every letter and capital. If it is meant, give columnMap: { ${name}: ${shown(nearly(name))} }.`);
    const factors = FACTORS.filter((name) => supplied.has(name));
    // (Between commas "1,200" is no decimal: a spreadsheet writes twelve hundred so.)
    const written = NUMBERS.map((name) => ({ name, cells: supplied.has(name) ? data.get(name) : Array(n).fill(null) }));
    const parse = text && numberParser(separator === "," ? "." : markOfColumns(written.map(({ cells }) => ({ cells: cells.map((cell) => cell ?? "") }))));
    for (const column of written) data.set(column.name, (column.values = numbersOf(column.cells, column.name, parse, separator === ",")));
    const thousands = text ? maybeThousands(written, separator) : [];
    if (!supplied.has("ScanID")) data.set("ScanID", Array.from({ length: n }, (_, i) => i + 1));
    if (!supplied.has("ReportID")) data.set("ReportID", data.get("ScanID"));
    if (!supplied.has("Condition")) data.set("Condition", Array(n).fill("all"));
    if (!supplied.has("Role")) data.set("Role", Array(n).fill("validation"));
    const absences = factors.flatMap((name) => absent.get(data.get(name)) ? [`${name} has "${absent.get(data.get(name)).trim()}", which counts as none given. If that is a label, write another.`] : []);
    const unit = o.independentUnit;
    if (unit !== "") {
      const name = data.has(unit) ? unit : Object.entries(o.columnMap).find(([, own]) => own === unit)?.[0];
      if (name === undefined) throw fail("Unit", `independentUnit of ${NAME}: the study has no column "${unit}". It has ${listed(supplied)}.`);
      if (NO_UNIT.includes(name)) throw fail("Unit", `independentUnit of ${NAME} must name a column that says which results are independent of each other (specimens, preparations, batches or laboratories); ${unit} does not.`);
      if (name !== unit) throw fail("Unit", `independentUnit of ${NAME}: columnMap gives your column "${unit}" the name ${name}; write independentUnit: "${name}".`);
    }
    for (const name of new Set(["ScanID", "ReportID", "Condition", "Role", ...factors, ...(unit === "" ? [] : [unit])])) data.set(name, labelsOf(data.get(name), name, factors.includes(name)));
    const ids = data.get("ScanID");
    const seen = new Map();
    ids.forEach((id, i) => {
      if (seen.has(id)) throw fail("ScanID", `Every row needs a ScanID of its own; "${id}" is in rows ${seen.get(id) + 1} and ${i + 1}. Scans that are averaged to one result share a ReportID instead.`, { row: i + 1 });
      seen.set(id, i);
    });
    const odd = data.get("Role").findIndex((role) => !ROLES.includes(role));
    if (odd >= 0) throw fail("Role", `Role must be ${ROLES.map((r) => `"${r}"`).join(", ")}; row ${odd + 1} has ${shown(data.get("Role")[odd])}.`, { row: odd + 1 });
    data.set("Level", supplied.has("Level") ? labelsOf(data.get("Level"), "Level") : data.get("Reference").map((v) => (Number.isNaN(v) ? null : numberLabel(v))));

    const warnings = thousands.concat(unread, absences, writtenTwice(new Map([...(supplied.has("Level") ? ["Level"] : []), "Condition", "ReportID", ...factors, ...(unit === "" ? [] : [unit])].map((name) => [name, data.get(name)]))));
    const factorLabels = Object.fromEntries(factors.map((name) => [name, data.get(name)]));
    const reused = engine().performanceReusedIdentity(JSON.stringify(factorLabels), n);
    if (reused) warnings.unshift(reused);
    data.set("IndependentID", unit === "" ? Array(n).fill("") : data.get(unit));

    // One report per ReportID.
    const groups = new Map();
    data.get("ReportID").forEach((id, i) => (groups.get(id) ?? groups.set(id, []).get(id)).push(i));
    const alike = (name, what = name) => {
      const labels = data.get(name);
      for (const [id, rows] of groups) {
        const other = rows.find((i) => labels[i] !== labels[rows[0]]);
        if (other !== undefined) throw fail("MixedReport", `The scans of one ReportID must have the same ${what}; "${id}" has ${labels[rows[0]] ?? "none"} in row ${rows[0] + 1} and ${labels[other] ?? "none"} in row ${other + 1}.`, { report: id });
      }
    };
    for (const name of ["Role", "Condition"]) alike(name);
    alike("IndependentID", unit);
    for (const name of factors) alike(name);
    // (A scan without a reference or a level does not differ from one with it.)
    const lone = (name) => {
      const values = data.get(name);
      for (const [id, rows] of groups) {
        const present = rows.filter((i) => values[i] !== null && !Number.isNaN(values[i]));
        const other = present.find((i) => values[i] !== values[present[0]]);
        if (other !== undefined) throw fail("MixedReport", `The scans of one ReportID must have the same ${name}; "${id}" has ${values[present[0]]} in row ${present[0] + 1} and ${values[other]} in row ${other + 1}.`, { report: id });
      }
    };
    lone("Reference");
    lone("Level");
    const [result, reference, signal] = NUMBERS.map((name) => data.get(name));
    // A scan that is missing makes the mean of its report missing.
    const mean = (rows, values) => rows.reduce((sum, i) => sum + values[i], 0) / rows.length;
    const reports = Array.from(groups, ([reportId, rows]) => {
      const [first] = rows;
      const known = rows.find((i) => !Number.isNaN(reference[i]));
      const [value, target] = [mean(rows, result), known === undefined ? NaN : reference[known]];
      return {
        reportId, role: data.get("Role")[first], condition: data.get("Condition")[first], independentId: data.get("IndependentID")[first],
        ...Object.fromEntries(factors.map((name) => [field(name), factorLabels[name][first]])),
        scans: rows.length, usableScans: rows.filter((i) => !Number.isNaN(result[i])).length, reference: target, result: value, signal: mean(rows, signal), error: value - target,
      };
    });
    const missing = (values) => values.filter(Number.isNaN).length;
    return { data, reports, warnings, design: { rows: n, reports: reports.length, missingResults: missing(result), missingReferences: missing(reference), factors, notes: [] } };
  }

  /** The rows of the study as objects: the columns that are read by the names of the results, any other by its own. */
  function observationsOf(data) {
    const taken = new Set(FIELDS.values());
    const names = [...data.keys()].map((name) => {
      if (FIELDS.has(name)) return FIELDS.get(name);
      let own = name;
      for (let k = 1; taken.has(own); k++) own = `${name}_${k}`;
      taken.add(own);
      return own;
    });
    const columns = [...data.values()];
    return columns[0].map((_, i) => Object.fromEntries(names.map((name, j) => [name, columns[j][i]])));
  }

  // --------------------------------------------------------------- one condition

  /** A table of the engine, with `more` in front of each row; its null is a number that cannot be given. */
  const rowsOf = (table, more) => table.map((row) => ({ ...more, ...Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value ?? NaN])) }));
  const numbers = (rows, key) => Float64Array.from(rows, (row) => row[key]);

  function assessCondition(condition, data, reports, factors, o) {
    const own = { condition };
    const withRole = (...roles) => reports.filter((report) => roles.includes(report.role));
    const units = (rows) => (o.independentUnit === "" ? "" : JSON.stringify(rows.map((row) => row.independentId)));
    const agreementOf = (rows) => {
      const { agreement, levels } = JSON.parse(engine().performanceAgreement(numbers(rows, "reference"), numbers(rows, "result"), units(rows), o.confidence, o.coverage, o.errorLimit, o.varianceRatio));
      return { agreement: rowsOf(agreement, own), levels: rowsOf(levels, own) };
    };
    const [result, reference, level] = ["Result", "Reference", "Level"].map((name) => data.get(name));
    const rows = data.get("Role").flatMap((role, i) => (role === "validation" && data.get("Condition")[i] === condition ? [i] : []));
    const precisionOf = (rows) => {
      const study = Object.fromEntries(["Level", ...factors].map((name) => [name, name === "Level" ? rows.map((i) => level[i]) : rows.map((i) => data.get(name)[i])]));
      const { components, precision, notes } = JSON.parse(engine().performancePrecision(Float64Array.from(rows, (i) => result[i]), JSON.stringify(study), o.scansPerResult, o.numSimulations, o.seed, o.confidence));
      return { components: rowsOf(components, own), precision: rowsOf(precision, own).map(({ condition, scope, ...row }) => ({ condition, scope, scansPerResult: o.scansPerResult, ...row })), notes };
    };

    const { agreement, levels } = agreementOf(withRole("validation"));
    const { components, precision, notes } = precisionOf(rows);
    const scoped = ({ precision }) => precision.find((row) => row.scope === o.scope);
    const factor = engine().performanceCoverageFactor(o.coverage);
    const precisionByLevel = [];
    const at = new Map(levels.map((row) => [row.reference, []]));
    for (const i of rows) at.get(reference[i])?.push(i);
    for (const row of levels) {
      let sd = scoped({ precision }).sd;
      if (o.precisionByLevel) {
        const alone = precisionOf(at.get(row.reference));
        for (const p of alone.precision) precisionByLevel.push({ ...p, reference: row.reference });
        sd = scoped(alone).sd;
      }
      row.projectedLower = row.bias - factor * sd;
      row.projectedUpper = row.bias + factor * sd;
    }
    const standards = withRole("validation", "low-level");
    const blanks = withRole("blank");
    const signals = JSON.parse(engine().performanceSignals(numbers(standards, "reference"), numbers(standards, "signal"), numbers(blanks, "signal"), units(blanks)));
    const sensitivity = rowsOf(signals.sensitivity, own).map(({ condition, standards, levels, slope, ...row }) => ({ condition, standards, levels, slope, units: `${o.signalUnits} / ${o.units}`, ...row }));
    const criteria = performanceCriteria(condition, agreement[0], levels, scoped({ precision }), o);
    return {
      criteria, testedLevels: testedLevels(levels, criteria), agreement, levels, precision, components, precisionByLevel, sensitivity, signalResponse: rowsOf(signals.signalResponse, own),
      lowLevels: agreementOf(withRole("low-level")).levels, notes: notes.map((note) => `${condition}: ${note}`),
    };
  }

  /** "within" when all of the evidence is inside the limits, "outside" when all of it is out, or, for the error of one report, when any is; else it does not decide. */
  function judged(low, high, least, most, single) {
    if (!Number.isFinite(low) || !Number.isFinite(high)) return UNCLEAR;
    if (low >= least && high <= most) return WITHIN;
    return high < least || low > most || single ? OUTSIDE : UNCLEAR;
  }

  function performanceCriteria(condition, fit, levels, precision, o) {
    const out = [];
    const add = (characteristic, reference, low, high, [least, most], basis, single = false) =>
      out.push({ condition, characteristic, reference, evidenceLower: low, evidenceUpper: high, limitLower: least, limitUpper: most, status: judged(low, high, least, most, single), basis });
    for (const [name, limit, key, basis] of [
      ["Bias", o.biasLimit, "bias", "confidence interval for mean signed error"],
      ["Individual error", o.errorLimit, "future", "prediction interval for one independent observed report"],
      ["Projected error", o.projectedErrorLimit, "projected", "plug-in normal error interval at selected precision scope"],
    ]) {
      if (Number.isNaN(limit)) continue;
      if (!levels.length) add(name, NaN, NaN, NaN, [-limit, limit], basis);
      for (const row of levels) add(name, row.reference, row[`${key}Lower`], row[`${key}Upper`], [-limit, limit], basis, key !== "bias");
    }
    const given = (limits) => limits.every(Number.isFinite);
    if (given([o.precisionLimit])) add("Precision", NaN, precision.lower, precision.upper, [0, o.precisionLimit], `${o.scope} SD confidence interval. ${precision.reason}`);
    if (given([o.linearityLimit])) add("Linearity", NaN, fit.maxDeparture, fit.maxDeparture, [0, o.linearityLimit], "observed maximum absolute level-mean departure from OLS");
    if (given(o.slopeLimits)) add("Slope", NaN, fit.slopeLower, fit.slopeUpper, o.slopeLimits, "OLS slope confidence interval");
    if (given(o.interceptLimits)) add("Intercept", NaN, fit.interceptLower, fit.interceptUpper, o.interceptLimits, "OLS intercept confidence interval");
    return out;
  }

  /** The worst of some states. */
  const worst = (states, good) => [OUTSIDE, UNCLEAR].find((state) => states.includes(state)) ?? good;

  /** Each level with the worst of its criteria; one of the whole range counts for every level. */
  function testedLevels(levels, criteria) {
    const own = new Map(levels.map((row) => [row.reference, []]));
    const general = [];
    for (const row of criteria) (own.get(row.reference) ?? general).push(row);
    return levels.map(({ condition, reference, reports }) => {
      const relevant = [...own.get(reference), ...general];
      return {
        condition, reference, reports, status: relevant.length ? worst(relevant.map((row) => row.status), WITHIN) : "no criteria supplied",
        limitingCharacteristics: relevant.filter((row) => row.status !== WITHIN).map((row) => row.characteristic).join(", "),
      };
    });
  }

  /** The system checks, each against checkLimit, and how many of each condition were. */
  function routineChecks(reports, conditions, limit) {
    const none = "no criterion supplied";
    const systemChecks = reports.filter((report) => report.role === "system-check").map((report) => {
      const size = Math.abs(report.error);
      return { ...report, status: Number.isNaN(limit) ? none : Number.isNaN(size) ? UNCLEAR : size <= limit ? WITHIN : OUTSIDE };
    });
    const systemSuitability = conditions.map((condition) => {
      const rows = systemChecks.filter((row) => row.condition === condition);
      const outside = rows.filter((row) => row.status === OUTSIDE).length;
      const missingPairs = rows.filter((row) => Number.isNaN(row.error)).length;
      return { condition, checks: rows.length, outside, missingPairs, status: Number.isNaN(limit) ? none : outside ? OUTSIDE : !rows.length || missingPairs ? UNCLEAR : WITHIN };
    });
    return { systemChecks, systemSuitability };
  }

  /**
   * Whether an analytical method does what it must, over the range tested
   * (patworks.validation.assessMethodPerformance): accuracy (bias at each
   * level with its interval, slope, intercept, departure from the line),
   * precision (variance components, and the SD of a result for the same
   * preparation, fresh preparations, other days, analysts or instruments, and
   * other laboratories), detection limits from blanks, each against the
   * limits that you give. No limit is ever proposed.
   *
   * `study`: one row per measurement, as columns ({ Result: [...], ... }), as
   * a list of rows, or as the text of a CSV file. Columns, by PATworks' names
   * (yours with `columnMap`: { Result: "PAT" }): Result (the only one needed)
   * and Reference in the same unit; ReportID (the scans that share one are
   * averaged to one result); Preparation, Day, Analyst, Instrument, Lab (one
   * label, one thing, throughout); Role ("validation", "low-level", "blank",
   * "system-check"); Signal, Condition, ScanID, Level (the material, where
   * there is no reference). Every other column is kept as it is.
   *
   * options (PATworks' defaults): units ("result units"), signalUnits ("signal
   * units"), columnMap, independentUnit (the column that says which results
   * are independent, such as "Lab" or "ReportID"; without it there is no
   * interval of the bias), scansPerResult (1), scope ("repeatability"; or
   * "scan", "intermediate", "reproducibility"), confidence and coverage
   * (0.95), precisionByLevel (false), numSimulations (200; 0: no intervals of
   * the precision), seed (150), varianceRatio (for a Deming line), and the
   * limits, NaN for none: biasLimit, errorLimit, projectedErrorLimit,
   * precisionLimit, linearityLimit, checkLimit, slopeLimits, interceptLimits.
   *
   * Returns { conclusion, criteria, testedLevels, agreement, levels,
   * precision, components, precisionByLevel, sensitivity, signalResponse,
   * lowLevels, systemChecks, systemSuitability, reports, observations, design
   * { rows, reports, missingResults, missingReferences, factors, notes },
   * options, warnings }: tables are lists of rows with PATworks' names in
   * camelCase, and NaN stands for what the study cannot tell.
   */
  async function assessMethodPerformance(study, options = {}) {
    const o = resolveOptions(options);
    const { data, reports, design, warnings } = prepareStudy(study, o);
    const conditions = [...new Set(data.get("Condition"))];
    const parts = conditions.map((condition) => assessCondition(condition, data, reports.filter((report) => report.condition === condition), design.factors, o));
    const table = (name) => parts.flatMap((part) => part[name]);
    design.notes = table("notes");
    const tables = Object.fromEntries(["criteria", "testedLevels", "agreement", "levels", "precision", "components", "precisionByLevel", "sensitivity", "signalResponse", "lowLevels"].map((name) => [name, table(name)]));
    const states = tables.criteria.map((row) => row.status);
    return {
      conclusion: states.length ? worst(states, "within supplied criteria at tested levels") : "no criteria supplied",
      ...tables, ...routineChecks(reports, conditions, o.checkLimit), reports, observations: observationsOf(data), design,
      options: { ...o, columnMap: { ...o.columnMap } }, warnings,
    };
  }

  return { assessMethodPerformance };
}

// Reports as one file to save (pw.writeMethodPerformanceReport, and those that
// you build with pw.report.create): a page that holds its tables and asks for
// nothing from elsewhere, and the same tables as files. patworks.js loads this file with the first call. The report of a result
// computes nothing: it shows what the result it is given holds. That of a model
// first works out its evidence from the model's predictions, as data. No DOM.
//
// The first part is what every report shares. A report is a content:
//   { name       what to call the page when it is saved
//     html       the page
//     files      { name: text }: the page (index.html, or report.html of a built
//                one), what it holds as JSON (settings.json, report.json), the CSV files
//     tables     the names of the CSV files, in PATworks' order
//     figures    []: pictures are not drawn yet
//     notShown   [{ item, reason, expected }]: what the reader should know is not in it
//     heldBack   true when results of test samples were kept out of it }

import { stepName, walkSteps } from "./contract.js";
import { entryLabel } from "./sample-table.js";

/** A CSV file above this is not put into the page as well. */
const MAX_LINK = 2e6;
/** What a browser may do in a saved page: show it, with its own style. */
const POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
/** What the style of PATworks' reports lacks: narrow screens, and paper. */
const MORE_STYLE = `<style>
h1,h2,p,li{overflow-wrap:anywhere}
th,td{vertical-align:top}
td{white-space:nowrap}
.t{text-align:left}
td.t{white-space:normal}
td.long{min-width:12rem}
.scroll{-webkit-overflow-scrolling:touch}
@media (max-width:52rem){body{padding:1rem .75rem 2rem;font-size:14.5px}thead th,td{padding:.4rem .45rem}}
@page{size:landscape;margin:12mm}
@media print{body{max-width:none;padding:0;background:#fff;font-size:9pt}.scroll{overflow:visible}table{font-size:7pt;overflow:visible}thead{display:table-header-group}tr{break-inside:avoid}h2{break-after:avoid}thead th,td{padding:2pt 3pt}td.long{min-width:0}.files{display:none}}
</style>`;

/** Half of a character pair, which no file can hold, as the sign for an unreadable one. */
const whole = (text) => text.replace(/[\ud800-\udfff]/gu, "\ufffd");

/**
 * A text cell of a CSV file, as the page's own exports write it (csvCell of
 * app.js; tools/check_reports.mjs holds the two together): one that a
 * spreadsheet would run as a formula gets an apostrophe in front.
 */
export function csvText(value) {
  const raw = String(value);
  const plainNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw);
  const text = (/^[=+\-@\t\r]/.test(raw) && !plainNumber) || raw.startsWith("'") ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The style of what a built report has besides (extraStyle in PATworks' Report.m). */
const BUILT_STYLE = `<style>
body{font-family:system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;overflow-wrap:anywhere}
td,th{overflow-wrap:normal}table.pw-kv td,table.pw-kv th{overflow-wrap:anywhere;white-space:normal}
h1,h2,h3{text-align:left}
h3{font-size:1.05rem;margin:1.3rem 0 .5rem;color:var(--pw-ink)}
.pw-subtitle{color:var(--pw-muted);font-size:1.08rem;margin:.2rem 0 .3rem}
.pw-meta,.pw-caption{color:var(--pw-muted);font-size:.9rem}
.pw-note{color:var(--pw-muted);font-style:italic}
nav.pw-toc{background:var(--pw-card);border:1px solid var(--pw-border);border-radius:6px;padding:.4rem 1.2rem;margin:1rem 0 1.5rem}
nav.pw-toc h2{font-size:1rem;margin:.5rem 0;color:var(--pw-ink)}
nav.pw-toc ol{margin:.2rem 0 .6rem;padding-left:1.4rem}nav.pw-toc li.pw-level-2{margin-left:1.2rem;list-style:circle}
.pw-cards{display:flex;flex-wrap:wrap;gap:.6rem;margin:.6rem 0 1rem}
.pw-card{background:var(--pw-card);border:1px solid var(--pw-border);border-radius:6px;padding:.45rem .8rem;min-width:7rem;max-width:100%}
.pw-name{font-size:.8rem;color:var(--pw-muted)}.pw-value{font-size:1.2rem;font-weight:600;font-variant-numeric:tabular-nums}
table.pw-kv{width:auto;max-width:100%}table.pw-kv th{text-align:left;font-weight:600;padding:.35rem .8rem;border-bottom:1px solid #e6edf3;background:none}
table.pw-kv td{text-align:left}
table.pw-metrics{width:auto}
footer{margin-top:2.5rem;border-top:1px solid var(--pw-border);padding-top:.6rem}
@media print{.pw-cards,.pw-card,table.pw-kv tr{break-inside:avoid}h3,.pw-caption{break-after:avoid}.pw-data{display:none}}
</style>`;

export function functions({ API_VERSION, Dataset, PatworksError, REPORT_STYLE, buildId, escapeHTML, findColumn, numbersOf, onlyOptions, resolveSteps, scoreResponse, shown, sprintfG, stable, writtenApart }) {
  // ------------------------------------------------------- what reports share

  /** A table: `columns` [{ key, name, text, long, none }], `text` true for a column of words, `long` for one of sentences, `none` what the page writes for no number instead of N/E. A number that JSON wrote as null is one that cannot be given. */
  const valueOf = (row, { key, text }) => row[key] ?? (text ? "" : NaN);
  const dated = (value) => (value instanceof Date ? (Number.isNaN(value.getTime()) ? "" : value.toISOString()) : value);

  function csvFile({ columns, rows }) {
    const cell = (value) => (typeof value === "number" ? sprintfG(value, 15) : typeof value === "boolean" ? String(Number(value)) : csvText(dated(value)));
    return whole([columns.map(({ name }) => csvText(name)), ...rows.map((row) => columns.map((column) => cell(valueOf(row, column))))].map((cells) => `${cells.join(",")}\n`).join(""));
  }

  /** A number on the page: five digits, a whole one in full. */
  const numberText = (v) => (Number.isSafeInteger(v) ? String(v) : sprintfG(v, 5));

  /** `say`: what the page writes for a value, instead of the rules of a method's report. */
  function tableHTML({ columns, rows }, say = null, className = "") {
    const kind = ({ text, long }) => (long ? ' class="t long"' : text ? ' class="t"' : "");
    // (A long name may break before a capital.)
    const head = columns.map(({ name, ...column }) => `<th scope="col"${kind(column)}>${escapeHTML(name).replace(/([a-z])(?=[A-Z])/g, "$1<wbr>")}</th>`).join("");
    const cell = (row, column) => {
      const value = valueOf(row, column);
      if (say) return `<td${kind(column)}>${escapeHTML(say(value))}</td>`;
      return `<td${kind(column)}>${typeof value !== "number" ? escapeHTML(dated(value)) : Number.isNaN(value) ? (column.none ?? "N/E") : numberText(value)}</td>`;
    };
    return [`<div class="scroll" tabindex="0"><table${className && ` class="${className}"`}><thead><tr>${head}</tr></thead><tbody>`, ...rows.map((row) => `<tr>${columns.map((column) => cell(row, column)).join("")}</tr>`), "</tbody></table></div>"];
  }

  /** A link that holds a file, called `words`; null for one too long for that. */
  function linkTo(name, text, words = name, attributes = "") {
    const data = encodeURIComponent(text);
    return data.length > MAX_LINK ? null : `<a${attributes} download="${escapeHTML(name)}" href="data:text/${name.endsWith(".json") ? "plain" : "csv"};charset=utf-8,${data}">${escapeHTML(words)}</a>`;
  }
  const tooLong = (text) => `too long for this page (${(text.length / 1e6).toFixed(1)} million characters); it is a file of its own`;

  /** The files of a report as links; one too long for that is named. */
  const fileList = (files) => Object.entries(files).map(([name, text]) => `<li>${linkTo(name, text) ?? `${escapeHTML(name)}: ${tooLong(text)}`}</li>`);

  /** The top of a page, up to its body. */
  const headOf = (title, ...more) => [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHTML(title)}</title>`,
    REPORT_STYLE,
    MORE_STYLE,
    ...more,
    "</head><body>",
  ];

  /** A content: `body` is a list of lines, already escaped; `files` without the page. */
  function contentOf({ name, title, body, files, tables, notShown, heldBack = false }) {
    const html = whole(
      [
        ...headOf(title),
        `<h1>${escapeHTML(title)}</h1>`,
        ...body,
        ...(notShown.length ? ["<h2>Not shown</h2>", "<ul>", ...notShown.map(({ item, reason }) => `<li>${escapeHTML(item)}: ${escapeHTML(reason)}</li>`), "</ul>"] : []),
        `<div class="files"><h2>Evidence and settings</h2><p>Every table with all its digits, as a file to save:</p><ul>`,
        ...fileList(files),
        "</ul></div></body></html>",
      ].join("\n") + "\n",
    );
    return { name, html, files: { "index.html": html, ...files }, tables, figures: [], notShown, heldBack };
  }

  const settingsFile = (options) => `${whole(JSON.stringify(options, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2))}\n`;

  function titleOf(name, { title }, usual) {
    if (title === undefined) return usual;
    if (typeof title !== "string" || !title.trim()) throw new PatworksError("INVALID_OPTION", `title of ${name} must be a text; got ${shown(title)}.`);
    return title;
  }

  // ------------------------------------------------- a report that you build

  const REPORT_CODES = { NoSection: "INVALID_INPUT", Metrics: "INVALID_INPUT", KeyValue: "INVALID_INPUT", NotShown: "INVALID_INPUT", Model: "INVALID_INPUT", NotFitted: "INVALID_INPUT", NotRegression: "UNSUPPORTED_MODEL", Data: "INVALID_INPUT", NoResponse: "MISSING_RESPONSE", CrossValidation: "INVALID_INPUT", GroupColumn: "NO_COLUMN" };
  const reportError = (name, message) => new PatworksError(REPORT_CODES[name], `${message} (patworks:report:${name})`, { id: `patworks:report:${name}` });
  const badOption = (message) => new PatworksError("INVALID_OPTION", message);
  const isRecord = (value) => value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
  /** A text that was given, or `usual` for none. */
  function textGiven(what, value, usual = "") {
    if (value === undefined) return usual;
    if (typeof value !== "string") throw badOption(`${what} must be a text; got ${shown(value)}.`);
    return value;
  }

  /** A value of a table, a card or a list as the report keeps it: a number, a text, true or false, null for none, or a list of these. */
  function kept(name, what, value) {
    if (value === undefined || value === null) return null;
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return String(value);
    if (value instanceof Date) return dated(value) || null;
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return Array.from(value, (v) => (typeof v === "bigint" ? String(v) : v));
    if (Array.isArray(value) && !value.some(Array.isArray)) return Array.from(value, (v) => kept(name, what, v));
    throw new PatworksError("INVALID_INPUT", `${name}: ${what} holds ${typeof value === "object" ? "an object" : `a ${typeof value}`}; give a number, a text, true or false, a date, or a list of these.`);
  }

  /** A number to read: four digits, a whole one in full; none as a dash, which a line under the table explains (numberText in Report.m). */
  const readable = (v) => (Number.isNaN(v) ? "–" : v === Infinity ? "∞" : v === -Infinity ? "−∞" : Number.isInteger(v) && Math.abs(v) < 1e15 ? String(v) : sprintfG(v, 4));
  /** A kept value to read (valueText in Report.m). */
  function valueText(value) {
    if (value === null) return "";
    if (typeof value === "number") return readable(value);
    if (!Array.isArray(value)) return String(value);
    const numbers = value.some((v) => typeof v === "number") && value.every((v) => v === null || typeof v === "number");
    return numbers ? `[${value.slice(0, 6).map((v) => readable(v ?? NaN)).join(" ")}${value.length > 6 ? " …" : ""}]` : value.map(valueText).join(", ");
  }
  const isGap = (value) => (Array.isArray(value) ? value.some(isGap) : Number.isNaN(value));

  /** Rows that were given, as a table: { columns, rows (a list of kept values each) }. A column of numbers has NaN where there is none. */
  function tableGiven(name, rows) {
    if (!Array.isArray(rows) || !rows.every(isRecord)) throw new PatworksError("INVALID_INPUT", `${name} takes a list of rows, each an object with a value per column: [{ Sample: "A", Moisture: 12.1 }, ...]${Array.isArray(rows) ? `; row ${rows.findIndex((row) => !isRecord(row)) + 1} is none` : `; got ${shown(rows)}`}.`);
    const names = [...rows.reduce((all, row) => Object.keys(row).reduce((set, key) => set.add(key), all), new Set())];
    const cells = rows.map((row) => names.map((key) => (Object.hasOwn(row, key) ? kept(name, `column ${shown(key)}`, row[key]) : null)));
    const columns = names.map((key, k) => {
      const some = cells.filter((row) => row[k] !== null);
      return { key: k, name: key, text: !some.length || some.some((row) => typeof row[k] !== "number") };
    });
    for (const { key } of columns.filter(({ text }) => !text)) for (const row of cells) row[key] ??= NaN;
    return { columns, rows: cells };
  }
  /** Its CSV file: a list in one cell, with all its digits. */
  const tableFile = ({ columns, rows }) =>
    csvFile({ columns, rows: rows.map((row) => row.map((value) => (Array.isArray(value) ? (value.every((v) => v === null || typeof v === "number") ? `[${value.map((v) => sprintfG(v ?? NaN, 15)).join(" ")}]` : value.map((v) => v ?? "").join(", ")) : value))) });

  const inlineHTML = (text) =>
    escapeHTML(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/<code>[^<]*<\/code>|\*\*((?:<code>[^<]*<\/code>|(?!<\/?code>).)+?)\*\*/g, (all, bold) => (bold === undefined ? all : `<strong>${bold}</strong>`));
  /** Paragraphs, "- " lists, **bold** and `code` (textHTML in Report.m). */
  function textHTML(text, style) {
    const kind = style === "note" ? ' class="pw-note"' : "";
    const html = [];
    let [paragraph, items] = [[], []];
    const flush = () => {
      if (paragraph.length) html.push(`<p${kind}>${inlineHTML(paragraph.join(" "))}</p>`);
      if (items.length) html.push(`<ul${kind}>${items.map((item) => `<li>${inlineHTML(item)}</li>`).join("")}</ul>`);
      [paragraph, items] = [[], []];
    };
    for (const line of text.split(/\r\n|\n|\r/)) {
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (bullet ? paragraph.length : items.length || !line.trim()) flush();
      if (bullet) items.push(bullet[1]);
      else if (line.trim()) paragraph.push(line.trim());
    }
    flush();
    return html;
  }

  const captionHTML = (caption) => (caption ? [`<p class="pw-caption">${escapeHTML(caption)}</p>`] : []);
  const gapNote = (gap) => (gap ? [`<p class="pw-meta">– = not available (too few values, or not defined here).</p>`] : []);
  /** What a block of a report is on the page; `file`: { name, text } of its table. */
  const BLOCKS = {
    text: ({ text, style }) => textHTML(text, style),
    // Sentences that may hold a name: nothing in them is a mark, a name with ** in it stays as it is.
    sentences: ({ lead, items, style }) => {
      const kind = style === "note" ? ' class="pw-note"' : "";
      return [...(lead ? [`<p${kind}>${escapeHTML(lead)}</p>`] : []), ...(items.length ? [`<ul${kind}>${items.map(({ flagged, sentence }) => `<li>${flagged ? "<strong>Flag:</strong> " : ""}${escapeHTML(sentence)}</li>`).join("")}</ul>`] : [])];
    },
    table: ({ caption, table, maxRows, metrics }, file) => {
      if (!file) return [...captionHTML(caption), `<p class="pw-meta">No rows.</p>`];
      const part = { columns: table.columns, rows: table.rows.slice(0, maxRows) };
      const link = linkTo(file.name, file.text, "All rows (CSV)", ' class="pw-data"');
      const count = table.rows.length > maxRows ? `Showing ${maxRows} of ${table.rows.length} rows. ` : "";
      return [...captionHTML(caption), ...tableHTML(part, valueText, metrics ? "pw-metrics" : ""), ...gapNote(part.rows.some((row) => row.some(isGap))), `<p class="pw-meta">${count}${link ?? `All rows are in ${escapeHTML(file.name)}, ${tooLong(file.text)}`}</p>`];
    },
    card: ({ caption, names, values }) => [
      ...captionHTML(caption),
      `<div class="pw-cards">${names.map((name, k) => `<div class="pw-card"><div class="pw-name">${escapeHTML(name)}</div><div class="pw-value">${escapeHTML(valueText(values[k][1]))}</div></div>`).join("")}</div>`,
      ...gapNote(values.some(([, value]) => isGap(value))),
    ],
    pairs: ({ caption, names, values }) => [...captionHTML(caption), `<table class="pw-kv"><tbody>`, ...names.map((name, k) => `<tr><th scope="row">${escapeHTML(name)}</th><td>${escapeHTML(values[k])}</td></tr>`), "</tbody></table>"],
  };

  /** A section as report.json has it (summaryStruct in Report.m); `files`: the name of each block's file, or "". */
  function sectionJSON({ title, level, blocks }, files) {
    const of = (...kinds) => blocks.map((block, k) => ({ ...block, file: files[k] })).filter(({ kind }) => kinds.includes(kind));
    const record = (names, values) => Object.fromEntries(names.map((name, k) => [name, values[k]]));
    return {
      Title: title,
      Level: level,
      Text: of("text", "sentences").map(({ kind, text, lead, items }) => (kind === "text" ? text : [...(lead ? [lead] : []), ...items.map(({ flagged, sentence }) => `- ${flagged ? "Flag: " : ""}${sentence}`)].join("\n"))),
      Metrics: blocks.flatMap((block, k) => {
        if (block.kind === "card") return [{ Caption: block.caption, Values: Object.fromEntries(block.values), File: "" }];
        if (!block.metrics) return [];
        return [{ Caption: block.caption, Values: block.table.rows.map((row) => record(block.table.columns.map(({ name }) => name), row)), File: files[k] }];
      }),
      KeyValues: of("pairs").map(({ caption, names, values }) => ({ Caption: caption, Items: names.map((name, k) => ({ Name: name, Value: values[k] })) })),
      Tables: of("table").filter(({ metrics }) => !metrics).map(({ caption, table, file }) => ({ Caption: caption, NumRows: table.rows.length, Columns: table.columns.map(({ name }) => name), File: file })),
      Figures: [],
    };
  }

  /**
   * A report under construction: { builder, what a script gets; put(block), for
   * a block that a script cannot make; content(more), the content, `more` over
   * it (`provenance` goes into report.json); created, its time }.
   */
  function draft({ title, subtitle, author }) {
    const created = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const generator = `PATworks Online, API version ${API_VERSION}`;
    const sections = [];
    const notShown = [];
    const put = (block) => {
      if (!sections.length) throw reportError("NoSection", "Call addSection() before you add something to a report.");
      sections.at(-1).blocks.push(block);
    };

    const builder = {
      /** A section, or with { level: 2 } one below the last. */
      addSection(heading, options = {}) {
        onlyOptions("addSection()", options, ["level"]);
        const { level = 1 } = options;
        if (typeof heading !== "string" || !heading.trim()) throw badOption(`addSection() takes the heading of the section, a text; got ${shown(heading)}.`);
        if (level !== 1 && level !== 2) throw badOption(`level of addSection() must be 1, or 2 for a section below another; got ${shown(level)}.`);
        sections.push({ title: heading, level, blocks: [] });
        return builder;
      },
      /** A text, or a list of its lines: an empty line starts a paragraph, "- " an item of a list; **bold** and `code`. { style: "note" }: how to read what follows. */
      addText(text, options = {}) {
        onlyOptions("addText()", options, ["style"]);
        const { style = "normal" } = options;
        const lines = Array.isArray(text) ? text : [text];
        if (!lines.every((line) => typeof line === "string")) throw new PatworksError("INVALID_INPUT", `addText() takes a text or a list of lines; got ${shown(lines.find((line) => typeof line !== "string"))}.`);
        if (style !== "normal" && style !== "note") throw badOption(`style of addText() must be "normal" or "note"; got ${shown(style)}.`);
        put({ kind: "text", text: lines.join("\n"), style });
        return builder;
      },
      /** A table: a list of rows { column: value }. { caption, maxRows: 50 }: how many the page shows; the CSV file has all. */
      addTable(rows, options = {}) {
        onlyOptions("addTable()", options, ["caption", "maxRows"]);
        const { maxRows = 50 } = options;
        if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw badOption(`maxRows of addTable() must be a whole number of at least 1; got ${shown(maxRows)}.`);
        put({ kind: "table", table: tableGiven("addTable()", rows), maxRows, caption: textGiven("caption of addTable()", options.caption) });
        return builder;
      },
      /** Numbers that matter: an object { name: value } as tiles, or a list of rows as a table, all of it shown. { caption, labels }: a label per tile. */
      addMetrics(values, options = {}) {
        onlyOptions("addMetrics()", options, ["caption", "labels"]);
        const caption = textGiven("caption of addMetrics()", options.caption);
        const { labels } = options;
        if (Array.isArray(values)) {
          if (labels !== undefined) throw reportError("Metrics", "addMetrics(): labels are for the tiles of one object; a table has the names of its columns.");
          put({ kind: "table", metrics: true, table: tableGiven("addMetrics()", values), maxRows: Math.max(1, values.length), caption });
          return builder;
        }
        if (!isRecord(values) || !Object.keys(values).length) throw reportError("Metrics", `addMetrics() takes one object with a value per metric, { RMSEP: 0.41 }, or a list of rows; got ${isRecord(values) ? "an empty object" : shown(values)}.`);
        const own = Object.entries(values).map(([name, value]) => [name, kept("addMetrics()", shown(name), value)]);
        if (labels !== undefined && !(Array.isArray(labels) && labels.length === own.length && labels.every((label) => typeof label === "string"))) throw reportError("Metrics", `labels of addMetrics() needs one text per metric (${own.length}).`);
        put({ kind: "card", caption, values: own, names: labels ? [...labels] : own.map(([name]) => (/^r2$/i.test(name) ? "R²" : name)) });
        return builder;
      },
      /** A list of names with their values, as text: (["Owner", "Batches"], ["QC lab", 3]). { caption } */
      addKeyValue(names, values, options = {}) {
        onlyOptions("addKeyValue()", options, ["caption"]);
        const caption = textGiven("caption of addKeyValue()", options.caption);
        const [left, right] = [names, values].map((given) => (ArrayBuffer.isView(given) ? Array.from(given) : Array.isArray(given) ? given : [given]));
        if (!left.every((name) => typeof name === "string")) throw reportError("KeyValue", `addKeyValue() takes the names as texts; got ${shown(left.find((name) => typeof name !== "string"))}.`);
        if (left.length !== right.length) throw reportError("KeyValue", `addKeyValue() needs one value per name: ${left.length} name(s), ${right.length} value(s).`);
        put({ kind: "pairs", caption, names: [...left], values: right.map((value, k) => valueText(kept("addKeyValue()", shown(left[k]), value) ?? NaN)) });
        return builder;
      },
      /** What is not in the report, and why; also in `notShown` of the content. Lists of the same length for several. { expected: true (false for a fault), identifier: "" } */
      addNotShown(item, reason, options = {}) {
        onlyOptions("addNotShown()", options, ["expected", "identifier"]);
        const { expected = true, identifier = "" } = options;
        const items = Array.isArray(item) ? item : [item];
        const all = (value) => (Array.isArray(value) ? value : Array(items.length).fill(value));
        const [reasons, asExpected, identifiers] = [Array.isArray(reason) ? reason : [reason], all(expected), all(identifier)];
        if ([reasons, asExpected, identifiers].some((list) => list.length !== items.length)) throw reportError("NotShown", `addNotShown() needs one reason per item (${items.length}), and one expected and identifier for all or for each.`);
        if (![items, reasons, identifiers].flat().every((text) => typeof text === "string")) throw reportError("NotShown", "addNotShown() takes the item, the reason and the identifier as texts.");
        if (!asExpected.every((value) => typeof value === "boolean")) throw badOption(`expected of addNotShown() must be true or false; got ${shown(asExpected.find((value) => typeof value !== "boolean"))}.`);
        if (!items.length) return builder;
        put(items.length === 1 ? { kind: "sentences", style: "note", lead: `Not shown (${items[0]}): ${reasons[0]}`, items: [] } : { kind: "sentences", style: "note", lead: "Not shown:", items: items.map((name, k) => ({ flagged: false, sentence: `${name}: ${reasons[k]}` })) });
        items.forEach((name, k) => notShown.push({ section: sections.at(-1).title, item: name, identifier: identifiers[k], reason: reasons[k], expected: asExpected[k] }));
        return builder;
      },
      /** The report as it is now: { name, html, files, tables, figures, notShown, heldBack }. */
      content: () => content(),
    };

    function content({ name = "report.html", heldBack = false, provenance = null, ...more } = {}) {
      const files = {};
      const ofBlocks = sections.map(({ blocks }) =>
        blocks.map(({ kind, table }) => {
          if (kind !== "table" || !table.columns.length) return null;
          const file = { name: `table-${String(Object.keys(files).length + 1).padStart(2, "0")}.csv`, text: tableFile(table) };
          files[file.name] = file.text;
          return file;
        }),
      );
      const html = whole(
        [
          ...headOf(title, BUILT_STYLE),
          `<header><h1>${escapeHTML(title)}</h1>`,
          ...(subtitle ? [`<p class="pw-subtitle">${escapeHTML(subtitle)}</p>`] : []),
          `<p class="pw-meta">${author ? `${escapeHTML(author)}  ·  ` : ""}Created ${created}</p></header>`,
          ...(sections.length ? [`<nav class="pw-toc"><h2>Contents</h2><ol>`, ...sections.map(({ title: heading, level }, k) => `<li class="pw-level-${level}"><a href="#section-${k + 1}">${escapeHTML(heading)}</a></li>`), "</ol></nav>"] : []),
          ...sections.flatMap(({ title: heading, level, blocks }, k) => [`<section id="section-${k + 1}"><h${level + 1}>${escapeHTML(heading)}</h${level + 1}>`, ...blocks.flatMap((block, j) => BLOCKS[block.kind](block, ofBlocks[k][j])), "</section>"]),
          `<footer class="pw-meta">Generated by ${escapeHTML(generator)}.</footer></body></html>`,
        ].join("\n") + "\n",
      );
      const summary = {
        Title: title, Subtitle: subtitle, Author: author, Created: created, Generator: generator,
        Sections: sections.map((section, k) => sectionJSON(section, ofBlocks[k].map((file) => file?.name ?? ""))),
        NotShown: notShown.map(({ section, item, identifier, reason, expected }) => ({ Section: section, Item: item, Identifier: identifier, Reason: reason, Expected: expected })),
        ...(provenance ? { Provenance: provenance } : {}),
      };
      return { name, html, files: { "report.html": html, "report.json": settingsFile(summary), ...files }, tables: Object.keys(files), figures: [], notShown: notShown.map((entry) => ({ ...entry })), heldBack, ...more };
    }
    return { builder, put, content, created };
  }

  /**
   * An empty report to fill (patworks.report.Report): title ("PATworks
   * report"), options subtitle and author. Gives a builder: addSection(),
   * addText(), addTable(), addMetrics(), addKeyValue(), addNotShown(), each of
   * which takes a copy of what it is given, puts it at the end and gives the
   * builder back; content() gives the report (see the top of this file): one
   * page, report.json and a CSV file per table. Nothing is written to a folder.
   */
  async function create(title = "PATworks report", options = {}) {
    const NAME = "report.create()";
    onlyOptions(NAME, options, ["subtitle", "author"]);
    return draft({ title: titleOf(NAME, { title }, title), subtitle: textGiven(`subtitle of ${NAME}`, options.subtitle), author: textGiven(`author of ${NAME}`, options.author) }).builder;
  }

  // ------------------------------------------- the performance of a method

  const PERFORMANCE_KEYS = { SD: "sd", RMSE: "rmse", RSDPercent: "rsdPercent", ReportID: "reportId", ScanID: "scanId", IndependentID: "independentId" };
  const WORDS = new Set(["Condition", "Scope", "Reason", "Source", "Characteristic", "Status", "Basis", "Units", "LimitingCharacteristics", "Role", "Level", "ReportID", "ScanID", "IndependentID", "Preparation", "Day", "Analyst", "Instrument", "Lab"]);
  /** The columns of PATworks' tables, by its names. */
  const LEVELS = "Condition Reference AttemptedReports MissingPairs Reports IndependentUnits Bias BiasLower BiasUpper RecoveryPercent RMSE SD RSDPercent FutureLower FutureUpper FractionWithinLimit Departure";
  const PRECISION = "Condition Scope ScansPerResult SD Lower Upper Reason";
  const REPORTS = (factors) => `ReportID Role Condition IndependentID ${factors.join(" ")} Scans UsableScans Reference Result Signal Error`;
  const TABLES = [
    ["agreement", "Agreement with the reference", "Condition Reports Levels Bias RMSE Slope Intercept SlopeLower SlopeUpper InterceptLower InterceptUpper DemingSlope DemingIntercept MaxDeparture LackOfFitF LackOfFitP"],
    ["levels", "Error at each level", `${LEVELS} ProjectedLower ProjectedUpper`],
    ["precision", "Precision of a result", PRECISION],
    ["components", "Sources of variance", "Condition Source Groups Variance SD Lower Upper"],
    ["criteria", "Criteria", "Condition Characteristic Reference EvidenceLower EvidenceUpper LimitLower LimitUpper Status Basis"],
    ["sensitivity", "Signal and detection limits", "Condition Standards Levels Slope Units Blanks BlankSD EstimatedDL EstimatedQL"],
    ["lowLevels", "Low levels", LEVELS],
    ["systemChecks", "System checks", (factors) => `${REPORTS(factors)} Status`],
    ["systemSuitability", "System suitability", "Condition Checks Outside MissingPairs Status"],
    ["testedLevels", "Tested levels", "Condition Reference Reports Status LimitingCharacteristics"],
    ["signalResponse", "Signal at each level", "Condition Reference Reports MeanSignal SignalSD AdjacentSlope"],
    ["precisionByLevel", "Precision at each level", `${PRECISION} Reference`],
    ["reports", "Results, one per report", REPORTS],
  ];
  /** The tables of the page, in this order; the others are files only. */
  const ON_PAGE = ["testedLevels", "criteria", "precision", "agreement", "levels", "sensitivity", "lowLevels", "systemSuitability"];
  const OBSERVED = ["Result", "Reference", "Signal", "Role", "Condition", "ReportID", "ScanID", "Level", "IndependentID", "Lab", "Day", "Analyst", "Instrument", "Preparation"];
  const keyOf = (name) => PERFORMANCE_KEYS[name] ?? name[0].toLowerCase() + name.slice(1);
  const columnOf = (name) => ({ key: keyOf(name), name, text: WORDS.has(name), long: name === "Basis" || name === "Reason" });

  /** The rows of the study: the columns that PATworks reads by its names, any other by its own. */
  function observationTable(rows) {
    const known = new Map(OBSERVED.map((name) => [keyOf(name), columnOf(name)]));
    const columns = Object.keys(rows[0] ?? {}).map((key) => known.get(key) ?? { key, name: key, text: rows.some((row) => typeof row[key] !== "number" && row[key] !== null) });
    return { columns, rows };
  }

  /**
   * The report of a result of assessMethodPerformance()
   * (patworks.validation.writeMethodPerformanceReport): the conclusion, the
   * criteria and the tables as one page that needs nothing else, with every
   * table as a CSV file inside it. Returns a content (see the top of this
   * file) instead of writing a folder; `files` holds what PATworks puts there
   * under its names, without pictures and the .mat file. N/E: not estimable.
   *
   * options: title, the heading of the page and of its tab ("Analytical method
   * performance"; PATworks calls the tab "Method performance").
   */
  async function writeMethodPerformanceReport(assessment, options = {}) {
    const NAME = "writeMethodPerformanceReport()";
    onlyOptions(NAME, options, ["title"]);
    const title = titleOf(NAME, options, "Analytical method performance");
    const a = assessment;
    const lacks = a && typeof a === "object" ? ["conclusion", "observations", "design", "options", ...TABLES.map(([key]) => key)].filter((key) => !(key in a)) : null;
    if (lacks?.length !== 0) {
      const why = a instanceof Promise ? "it is still running: write await in front of assessMethodPerformance()" : lacks ? `it has no ${lacks[0]}` : `got ${shown(a)}`;
      throw new PatworksError("INVALID_INPUT", `${NAME} takes the result of assessMethodPerformance(); ${why}.`);
    }
    const tables = new Map(TABLES.map(([key, heading, names]) => [key, { heading, columns: (typeof names === "string" ? names : names(a.design.factors)).split(/ +/).map(columnOf), rows: a[key] }]));
    // (A criterion without a reference value is one of the whole range.)
    tables.get("criteria").columns.find(({ name }) => name === "Reference").none = "all";
    tables.set("observations", { heading: "Rows of the study", ...observationTable(a.observations) });

    const paragraph = (text) => `<p>${escapeHTML(text)}</p>`;
    const { units, scope, scansPerResult } = a.options;
    const files = Object.fromEntries([...tables].map(([key, table]) => [`${key.toLowerCase()}.csv`, csvFile(table)]));
    const names = Object.keys(files);
    files["settings.json"] = settingsFile(a.options);
    const body = [
      `<h2>Conclusion: ${escapeHTML(a.conclusion)}</h2>`,
      paragraph(`${a.design.rows} physical observations, ${a.design.reports} reportable units. Measurement units are ${units}. Precision scope is ${scope} for ${scansPerResult} scan(s) per preparation.`),
      paragraph("Individual prediction intervals (Future) describe independent observed reports. Projected intervals combine the bias of a level and the estimated precision for the selected operating conditions. N/E means insufficient evidence."),
      ...[...a.design.notes, ...(a.warnings ?? [])].map(paragraph),
      ...ON_PAGE.flatMap((key) => (tables.get(key).rows.length ? [`<h2>${tables.get(key).heading}</h2>`, ...tableHTML(tables.get(key))] : [])),
    ];
    return contentOf({
      name: "method-performance.html", title, body, files, tables: names,
      notShown: [{ item: "Pictures of error and precision", reason: "they are not drawn yet; their numbers are in levels.csv, precision.csv and components.csv", expected: true }],
    });
  }

  // -------------------------------- the evidence of a calibration, as data

  const mismatch = (message) => new PatworksError("RESPONSE_MISMATCH", `${message} (patworks:plot:ResponseMismatch)`, { id: "patworks:plot:ResponseMismatch" });

  /** A count with the noun that fits it: "1 sample", "3 samples". */
  const countOf = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const isAre = (n) => (n === 1 ? "is" : "are");
  const percent = (fraction) => `${sprintfG(100 * fraction, 4)} %`;
  const capital = (text) => text[0].toUpperCase() + text.slice(1);
  /** Up to six names, then how many more. */
  const listed = (names) => names.slice(0, 6).join(", ") + (names.length > 6 ? ` and ${names.length - 6} more` : "");
  const largest = (list) => list.reduce((most, v) => (v > most ? v : most), -Infinity);
  const smallest = (list) => list.reduce((least, v) => (v < least ? v : least), Infinity);
  const finite = (list) => Array.from(list).filter(Number.isFinite);
  const magnitude = (list) => finite(list).reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  /** An error that is zero but for rounding, against the largest reference value, as 0 (zeroToRounding.m). */
  const cleaned = (value, scale) => (Math.abs(value) < 1e-12 * scale ? 0 : value);

  /**
   * A name as it is compared: no case, no space around it. "" for a response
   * without a name of its own ("y" is what the engine calls one, "response"
   * what the readers of spectra do).
   */
  const nameKey = (name) => {
    const key = String(name ?? "").trim().toLowerCase();
    return key === "y" || key === "response" ? "" : key;
  };

  /**
   * Prediction metrics of one set (metricsRow.m), of the pairs that both have:
   * PATworks' predictionMetrics, the standard error of the slope and
   * RPD = SD / RMSE. null without a pair.
   */
  function metricsRow(set, metric, reference, predicted) {
    const pairs = Array.from(reference, (y, i) => i).filter((i) => Number.isFinite(reference[i]) && Number.isFinite(predicted[i]));
    if (!pairs.length) return null;
    const y = Float64Array.from(pairs, (i) => reference[i]);
    const s = scoreResponse(y, Float64Array.from(pairs, (i) => predicted[i]));
    const mean = y.reduce((sum, v) => sum + v, 0) / y.length;
    const scale = magnitude(y);
    const rmse = cleaned(s.rmse, scale);
    return {
      set, metric, n: y.length, rmse, sep: cleaned(s.sep, scale), bias: cleaned(s.bias, scale), r2: s.r2, slope: s.slope,
      intercept: cleaned(s.bias + mean * (1 - s.slope), scale), syx: cleaned(s.syx, scale), slopeSE: s.syx / Math.sqrt(y.reduce((sum, v) => sum + (v - mean) ** 2, 0)),
      rpdLabel: metric.replace("RMSE", "RPD"), referenceSD: s.referenceSD, rpd: rmse === 0 ? (s.referenceSD > 0 ? Infinity : NaN) : s.rpd,
    };
  }

  /** P(X >= k) of a binomial count: k or more of n, each with probability p. */
  function binomialTail(k, n, p) {
    if (k <= 0) return 1;
    // The side of k that does not hold the middle of the distribution, from k outwards.
    const upper = k > n * p;
    let j = upper ? k : k - 1;
    let log = j * Math.log(p) + (n - j) * Math.log1p(-p);
    for (let i = 1; i <= j; i++) log += Math.log((n - j + i) / i);
    let term = Math.exp(log);
    let sum = 0;
    while (term > 0 && j >= 0 && j <= n) {
      sum += term;
      if (upper) term *= ((n - j++) / j) * (p / (1 - p));
      else term *= (j / (n - --j)) * ((1 - p) / p);
    }
    return upper ? Math.min(1, sum) : Math.max(0, 1 - sum);
  }

  // ---- what is given

  function checkFitted(name, fitted) {
    if (fitted instanceof Promise) throw reportError("Model", `${name} takes a fitted model, and this one is still being fitted: write await in front of fit().`);
    if (fitted && typeof fitted === "object" && typeof fitted.predict !== "function" && typeof fitted.fit === "function") throw reportError("NotFitted", `${name} takes a fitted model, and this is a template: fit it first (await template.fit(cal)).`);
    if (!fitted || typeof fitted !== "object" || typeof fitted.predict !== "function") throw reportError("Model", `${name} takes a fitted regression model or pipeline; got ${shown(fitted)}.`);
    if ("classes" in fitted) throw reportError("NotRegression", `${name} is for a model that predicts numbers; this one is a classifier.`);
    if (!("responseName" in fitted || Array.isArray(fitted.responseNames)) || !fitted.axis) throw reportError("Model", `${name} takes a fitted regression model, which predicts one value for each spectrum of a dataset; this ${fitted.modelType ?? "object"} does not.`);
  }

  function checkSets(name, cal, test) {
    for (const [what, data] of [["cal", cal], ["test", test]]) {
      if (what === "test" && (data === null || data === undefined)) continue;
      if (!(data instanceof Dataset)) throw reportError("Data", `${what} of ${name} must be a dataset${what === "test" ? ", or null for none" : ""}; got ${shown(data)}.`);
    }
    if (test && test.cols !== cal.cols) throw reportError("Data", `test has ${test.cols} variables; cal has ${cal.cols}.`);
  }

  /** Whether these are the names that responses have when nobody named them ("y1", "y2" for several). */
  const unnamed = (names) => (names.length === 1 ? nameKey(names[0]) === "" : names.every((name, j) => name === `y${j + 1}`));
  const quoted = (names) => names.map((name) => shown(name ?? "")).join(", ");

  /**
   * The response that the report is of, by the option `response` (a name, or its
   * place from 0): { at, name (what the report calls it), names (all of cal), cal
   * (with that response alone) }. A dataset has one or several.
   */
  function chosenResponse(cal, response) {
    const names = cal.responseNames;
    const at = typeof response === "string" ? names.findIndex((name) => nameKey(name) === nameKey(response)) : response;
    if (at === -1) throw reportError("NoResponse", `cal has no response ${shown(response)} (it has ${quoted(names)}).`);
    if (!Number.isInteger(at) || !(at in names)) throw reportError("NoResponse", `response must be a name, or a place from 0 to ${names.length - 1}; got ${shown(response)}.`);
    const own = cal.response(at);
    if (!own.y.some(Number.isFinite)) throw reportError("NoResponse", `cal has no reference values${names.length > 1 ? ` of ${shown(names[at])}` : ""}.`);
    return { at, name: unnamed(names) ? `Response ${at + 1}` : names[at], names, cal: own };
  }

  /**
   * Of predictions that `what` made ({ ids, values, responseName or
   * responseNames }), those of the response `chosen`: found by name, or by place
   * where a side has no names (bResponseColumn.m). Different responses are never
   * compared.
   */
  function valuesOf(predictions, what, { at, name, names }) {
    const theirs = predictions.responseNames ?? [predictions.responseName ?? ""];
    const q = theirs.length;
    let k = theirs.findIndex((other) => nameKey(other) !== "" && nameKey(other) === nameKey(names[at]));
    if (k < 0 && (unnamed(theirs) || unnamed(names)) && at < q && (q === 1 || q === names.length)) k = at;
    if (k < 0) {
      const known = names.find((one) => theirs.some((other) => nameKey(other) !== "" && nameKey(other) === nameKey(one)));
      throw mismatch(`${what} predicts ${quoted(theirs)}, and the reference values of cal are ${shown(name)}.${known === undefined ? "" : ` For a report of the other one: response: ${JSON.stringify(known)}.`}`);
    }
    return q === 1 ? predictions.values : Float64Array.from({ length: predictions.values.length / q }, (_, i) => predictions.values[i * q + k]);
  }

  /**
   * The option `confirmation`, in the form a recipe has it: whether the results
   * of the test set are held back, and the log. undefined or false: no log.
   */
  function confirmationOf(name, confirmation) {
    if (confirmation === undefined || confirmation === null || confirmation === false) return { heldBack: false, exposures: null };
    const { testResultsShown, exposures } = Object(confirmation);
    if (typeof testResultsShown !== "boolean") {
      throw new PatworksError("INVALID_OPTION", `confirmation of ${name} must be false, or say whether the test results were shown: { testResultsShown: true or false, exposures }, as a recipe has it; got ${typeof confirmation === "object" ? `testResultsShown ${shown(testResultsShown)}` : shown(confirmation)}.`);
    }
    if (exposures !== undefined && !(Array.isArray(exposures) && exposures.every((entry) => entry !== null && typeof entry === "object"))) throw new PatworksError("INVALID_OPTION", `exposures in confirmation of ${name} must be a list of entries { at, how, model }.`);
    return { heldBack: !testResultsShown, exposures: exposures ?? [] };
  }

  /**
   * The test set without what tells its results, by a list of what may stay:
   * a field that a dataset gets later is not kept by accident. `forModel` also
   * has the columns about the samples, as a step may read them; it goes to the
   * model alone. Its responses, however many, become one without a name.
   */
  function withoutResults(test, forModel) {
    const { name, axis, axisName, axisUnit, X, ids, roles, sourceRows, groups, groupName, samples } = test;
    return new Dataset({ name: forModel ? name : "", axis, axisName, axisUnit, responseName: "", responseUnit: "", X, y: new Float64Array(ids.length).fill(NaN), ids, roles, sourceRows, source: {}, ...(forModel ? { groups, groupName, samples } : {}) });
  }

  /** The rows of `test` whose spectrum is in `cal` too, number for number. */
  function rowsInBoth(cal, test) {
    const p = cal.cols;
    const key = (X, row) => `${X[row * p]} ${X[row * p + (p >> 1)]} ${X[row * p + p - 1]}`;
    const places = new Map();
    cal.ids.forEach((_, i) => {
      const at = key(cal.X, i);
      if (places.has(at)) places.get(at).push(i);
      else places.set(at, [i]);
    });
    const alike = (i, k) => {
      for (let j = 0; j < p; j++) if (!Object.is(cal.X[i * p + j], test.X[k * p + j])) return false;
      return true;
    };
    return test.ids.flatMap((_, k) => ((places.get(key(test.X, k)) ?? []).some((i) => alike(i, k)) ? [k] : []));
  }

  /**
   * The reference values of the test set for the response `chosen`, matched by
   * name, or by place where a side has no names, with their unit; or why there
   * are none (alignResponses.m).
   */
  function testReferences({ at, name, names }, test) {
    const theirs = test.responseNames;
    const none = (note) => ({ y: new Float64Array(test.rows).fill(NaN), unit: "", note });
    if (!test.Y.some(Number.isFinite)) return none("the test set has no reference values");
    let k = theirs.findIndex((other) => nameKey(other) !== "" && nameKey(other) === nameKey(names[at]));
    if (k < 0 && theirs.length === names.length && (unnamed(names) || unnamed(theirs))) k = at;
    if (k < 0 && unnamed(names)) return none(`the calibration responses have no names and the test set has ${countOf(theirs.length, "response")} (${theirs.join(", ")}) against ${names.length}, so they cannot be matched; name the responses of both sets`);
    if (k < 0) return none(`the test set has no response named "${name}" (it has ${theirs.join(", ")})`);
    const { y, responseUnit } = test.response(k);
    return y.some(Number.isFinite) ? { y, unit: responseUnit ?? "", note: "" } : none(`the test set has no reference values of ${name}`);
  }

  // ---- the cross-validation

  /**
   * What the option crossValidation holds: { values, a prediction of each row of
   * cal, or null; pooled, those of repeated or partial splits with their rows;
   * splits, a list of { train, test } (positions) or null; components }.
   */
  function crossValidated(name, given, chosen) {
    const { cal } = chosen;
    if (given === undefined || given === null) return null;
    const refuse = (message) => reportError("CrossValidation", message);
    if (given instanceof Promise) throw refuse(`crossValidation of ${name} is still running: write await in front of crossValidate().`);
    // (A search keeps the folds, its best cross-validation the predictions.)
    const cv = given.bestCV ? { ...given.bestCV, foldIds: given.foldIds, splits: given.splits } : given;
    const { predictions, pooledPredictions, pooledSampleIndices } = Object(cv);
    const values = (p) => (Array.isArray(p?.values) || ArrayBuffer.isView(p?.values)) && Array.isArray(p.ids) && p.ids.length * (p.responseNames?.length ?? 1) === p.values.length;
    if (!values(predictions) && !(values(pooledPredictions) && Array.isArray(pooledSampleIndices))) throw refuse(`crossValidation of ${name} must be the result of crossValidate() or nestedValidate() for a regression model, or of a search; got ${typeof given === "object" ? "an object without its predictions" : shown(given)}.`);
    const column = valuesOf(predictions ?? pooledPredictions, "The cross-validation", chosen);
    const out = { values: null, pooled: null, splits: splitsOf(cv, cal), components: cv.components ?? null, warnings: Array.isArray(cv.warnings) ? cv.warnings.map(String) : [], seeds: seedsOf(given) };
    if (values(predictions)) {
      if (predictions.ids.length !== cal.rows) throw refuse(`The cross-validation has ${predictions.ids.length} predictions for ${cal.rows} calibration samples.`);
      const at = predictions.ids.findIndex((id, i) => id !== cal.ids[i]);
      if (at >= 0) throw refuse(`The cross-validation is of other samples than cal, or of the same in another order: its sample ${at + 1} is ${predictions.ids[at]}, that of cal ${cal.ids[at]}.`);
      return { ...out, values: column };
    }
    if (pooledSampleIndices.length !== pooledPredictions.ids.length || !pooledSampleIndices.every((row, k) => Number.isInteger(row) && cal.ids[row] === pooledPredictions.ids[k])) throw refuse("The pooled predictions of the cross-validation are not of the samples of cal.");
    return { ...out, pooled: { rows: pooledSampleIndices, values: column } };
  }

  /** The seeds that a result records (recordedSeeds.m). One that its folds did not use, as they were not random, says nothing. */
  const seedsOf = (given) => [
    ...new Set(
      [given, given.split, given.options]
        .filter((place) => place && Number.isFinite(place.seed) && (place.method === undefined || place.method === "kfold"))
        .map(({ seed }) => `Cross-validation: seed = ${seed}`),
    ),
  ];

  /** The folds of a cross-validation as [{ train, test }], or fold ids as { foldIds }; null when they are not recorded for the rows of cal. */
  function splitsOf(cv, cal) {
    const n = cal.rows;
    const rows = (list) => Array.isArray(list) && list.length > 0 && list.every((i) => Number.isInteger(i) && i >= 0 && i < n);
    if (Array.isArray(cv.splits) && cv.splits.length) {
      return cv.splits.every((split) => rows(split?.trainIndices) && rows(split?.testIndices)) ? cv.splits.map((split) => ({ train: split.trainIndices, test: split.testIndices })) : null;
    }
    if (Array.isArray(cv.outerFolds) && cv.outerFolds.length) {
      const place = new Map(cal.ids.map((id, i) => [id, i]));
      const positions = (ids) => (Array.isArray(ids) ? ids.map((id) => place.get(id)) : null);
      const folds = cv.outerFolds.map((fold) => ({ train: positions(fold.trainIds), test: positions(fold.testIds) }));
      return folds.every(({ train, test }) => rows(train) && rows(test)) ? folds : null;
    }
    const { foldIds } = cv;
    return (Array.isArray(foldIds) || ArrayBuffer.isView(foldIds)) && foldIds.length === n ? { foldIds: Array.from(foldIds) } : null;
  }

  // ---- groups and repeats (groupSummary.m)

  const NO_LABEL = "(no label)";
  /** A label for each row: the entries of a column, one text for a moment however it was written. */
  const labelsIn = (dataset, name) => {
    const column = findColumn(dataset, name);
    return column.values.map((_, i) => entryLabel(column, i)).map((label) => (label.trim() === "" ? NO_LABEL : label));
  };
  const count = (labels) => labels.reduce((counts, label) => counts.set(label, (counts.get(label) ?? 0) + 1), new Map());
  const range = (counts) => (smallest(counts) === largest(counts) ? `${smallest(counts)}` : `${smallest(counts)} to ${largest(counts)}`);

  /** Which column of `cal` groups its samples: the one asked for, its groups, Batch, BatchID or Group, or repeated SampleIDs. */
  function groupingOf(cal, asked) {
    const names = cal.samples?.names ?? [];
    if (asked !== "") {
      try {
        return { kind: "column", column: asked, labels: labelsIn(cal, asked) };
      } catch (error) {
        if (error.code !== "NO_COLUMN") throw error;
        throw reportError("GroupColumn", `groupColumn: ${error.message}`);
      }
    }
    if (cal.groups) return { kind: "column", column: cal.groupName ?? "group", labels: labelsIn(cal, cal.groupName ?? "group") };
    const named = ["batch", "batchid", "group"].map((wanted) => names.find((name) => name.toLowerCase() === wanted)).find(Boolean);
    if (named) return { kind: "column", column: named, labels: labelsIn(cal, named) };
    if (names.includes("SampleID")) {
      // (A sample without an ID is no repeat of another one.)
      const labels = labelsIn(cal, "SampleID").map((label, i) => (label === NO_LABEL ? `(no ID, row ${i + 1})` : label));
      if (new Set(labels).size < labels.length) return { kind: "replicates", column: "SampleID", labels };
    }
    return { kind: "none", column: "", labels: null };
  }

  /** The labels of the test set in that column, a whole number written as in cal ("10.0" and "10" are one); null without the column. */
  function testLabels(cal, test, { column, labels }) {
    let theirs;
    try {
      theirs = labelsIn(test, column);
    } catch (error) {
      if (error.code !== "NO_COLUMN") throw error;
      return { labels: null, apart: null };
    }
    const twice = writtenApart([labels, theirs], [cal, test].map((data) => numbersOf(data, column)?.values));
    const ours = new Map(twice.filter(({ number }) => Number.isInteger(number)).flatMap(({ names: [here, there] }) => there.map((name) => [name, here[0]])));
    return { labels: theirs.map((label) => ours.get(label) ?? label), apart: twice.find(({ number }) => !Number.isInteger(number))?.names ?? null };
  }

  /** The groups with rows in both parts of a split, in PATworks' order: split by split, and there by name. */
  function dividedGroups(labels, splits) {
    const divided = new Set();
    const add = (names) => [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).forEach((name) => divided.add(name));
    if (splits.foldIds) {
      const folds = new Map(); // of each group
      labels.forEach((label, i) => folds.set(label, (folds.get(label) ?? new Set()).add(splits.foldIds[i])));
      const spread = [...folds].filter(([, own]) => own.size > 1);
      const order = [...new Set(spread.flatMap(([, own]) => [...own]))].sort((a, b) => a - b);
      for (const fold of order) add(spread.filter(([, own]) => own.has(fold)).map(([name]) => name));
    } else {
      for (const { train, test } of splits) {
        const trained = new Set(train.map((i) => labels[i]));
        add(new Set(test.map((i) => labels[i]).filter((label) => trained.has(label))));
      }
    }
    return [...divided];
  }

  /**
   * How the samples group, and what calibration, test set and folds did with
   * it: { kind: "column", "replicates" or "none", column, calibration, test (a
   * label per row, or null), table (rows per group and set) } and its checks.
   * `heldBack`: of the groups of the test set only how many are in cal as well,
   * as a name can hold a result.
   */
  function groupSummary(cal, test, asked, cv, heldBack, add) {
    const own = groupingOf(cal, asked);
    const { kind, column, labels } = own;
    if (kind === "none") {
      add("groups", false, "Samples are treated as independent: the data have no groups, no column Batch, BatchID or Group (name another with groupColumn) and no repeated sample IDs, so nothing was grouped.");
      return { kind, column, calibration: null, test: null, table: null };
    }
    const n = labels.length;
    const counts = count(labels);
    const names = [...counts.keys()];
    const theirs = test ? testLabels(cal, test, own) : { labels: null, apart: null };
    const testNames = theirs.labels ? [...count(theirs.labels).keys()] : [];
    const shared = testNames.filter((name) => counts.has(name));
    const unnamed = "(they are not named while the test results are held back)";
    if (kind === "column") {
      const alone = names.filter((name) => counts.get(name) === 1);
      const single = names.length > 1 && alone.length ? `; ${alone.length} with a single sample (${listed(alone)})` : "";
      add("groups", false, names.length === 1 ? `The calibration samples form 1 group by ${column} (${names[0]}, ${countOf(n, "sample")}).` : `The calibration samples form ${names.length} groups by ${column} (${range([...counts.values()])} ${largest([...counts.values()]) === 1 ? "sample" : "samples"} per group)${single}.`);
      if (test && !theirs.labels) add("test groups", false, `The test set has no column ${column}, so it is not known whether its samples come from the calibration groups.`);
      else if (test && heldBack) add("test groups", false, shared.length ? `${countOf(shared.length, "group")} of the test set also ${shared.length === 1 ? "occurs" : "occur"} in the calibration set ${unnamed}: for these the test set describes new samples of a known group, not a new group.` : `No group of the test set is in the calibration set ${unnamed}: it estimates the performance on a new group.`);
      else if (test && !shared.length) add("test groups", false, `The test set holds ${countOf(testNames.length, "whole group")} that ${isAre(testNames.length)} not in the calibration set (${listed(testNames)}): it estimates the performance on a new group.`);
      else if (test) add("test groups", false, `${shared.length} of the ${countOf(testNames.length, "test group")} also ${shared.length === 1 ? "occurs" : "occur"} in the calibration set (${listed(shared)}): for these the test set describes new samples of a known group, not a new group.`);
    } else {
      add("groups", false, `The calibration set has repeated sample IDs: ${countOf(names.length, "sample")} in ${n} rows (${range([...counts.values()])} rows per sample ID); rows with the same ID are read as replicate scans of one sample.`);
      if (theirs.labels && !shared.length) add("test groups", false, "No test sample ID occurs in the calibration set.");
      else if (theirs.labels) add("test groups", true, `${countOf(shared.length, "sample ID")} ${shared.length === 1 ? "occurs" : "occur"} in both the calibration and the test set ${heldBack ? unnamed : `(${listed(shared)})`}: replicate scans of a calibration sample are not an independent test.`);
    }
    if (theirs.apart) add("test groups", false, `${heldBack ? "A group of the calibration set and one of the test set" : `"${theirs.apart[0][0]}" (calibration) and "${theirs.apart[1][0]}" (test)`} are one number, written in two ways, and count as two groups here; if they are one, write them alike in the files.`);
    if (cv) {
      const word = kind === "column" ? "group" : "sample ID";
      const divided = cv.splits && dividedGroups(labels, cv.splits);
      if (!divided) add("folds", false, `The cross-validation does not record its folds for these samples, so the report cannot tell whether a ${word} was kept in one fold.`);
      else if (!divided.length) add("folds", false, `Cross-validation kept every ${word} in one fold (${cv.splits.foldIds ? new Set(cv.splits.foldIds).size : cv.splits.length} splits): the cross-validated result estimates the performance on a new ${word}.`);
      else add("folds", true, `Cross-validation split ${divided.length} of ${names.length} ${word}s between training and test (${listed(divided)}): the cross-validated result is optimistic for a new ${word}. Keep them together with crossValidate(template, cal${cal.groups && column === (cal.groupName ?? "group") ? "" : `.withGroups(${JSON.stringify(column)})`}, { method: "groups" }).`);
    }
    const listedToo = test && theirs.labels && !heldBack;
    const inTest = listedToo ? count(theirs.labels) : null;
    const table = kind === "column" ? [...new Set([...names, ...(listedToo ? testNames : [])])].map((group) => ({ group, calibration: counts.get(group) ?? 0, ...(listedToo ? { test: inTest.get(group) ?? 0 } : {}) })) : null;
    return { kind, column, calibration: labels, test: listedToo ? theirs.labels : null, table };
  }

  // ---- T² and Q

  /** The fitted model that another one is around, as in correctBias() and splitConformal(); null for a pipeline, whose `model` is the engine's. */
  const innerOf = (fitted) => (!fitted.steps && typeof fitted.model?.predict === "function" ? fitted.model : null);
  /**
   * The ids of the rows a model was fitted on; null for one that does not keep
   * them. Of one around other models (correctBias(), splitConformal(),
   * predictionEnsemble()) the rows of those.
   */
  function fittedIds(fitted) {
    if (fitted.trainIds) return fitted.trainIds;
    if (fitted.trainingIds && fitted.calibrationIds) return [...fitted.trainingIds, ...fitted.calibrationIds];
    const inner = innerOf(fitted) ?? fitted.members?.[0];
    return inner ? fittedIds(inner) : null;
  }
  /** Every row whose reference value it has learnt from, those of a correction made afterwards too. */
  function learntIds(fitted) {
    const inner = innerOf(fitted);
    return new Set([...(fittedIds(fitted) ?? []), ...(fitted.statistics?.ids ?? []), ...[...(fitted.members ?? []), ...(inner ? [inner] : [])].flatMap((one) => [...learntIds(one)])]);
  }

  /** T² and Q of the rows the model was fitted on, against the limits for them; null when `cal` holds other spectra under their ids. */
  async function ownStatistics(fitted, cal, ids) {
    const ordered = ids.length === cal.rows && ids.every((id, i) => id === cal.ids[i]) ? cal : cal.select(ids);
    try {
      return await fitted.diagnostics(ordered, { cohort: "calibration" });
    } catch (error) {
      if (error.code !== "NOT_CALIBRATION") throw error;
    }
    // Gaps that the model filled itself: what was measured must be the same.
    const filled = fitted.calibration?.X;
    if (!ordered.X.some(Number.isNaN) || filled?.length !== ordered.X.length || !ordered.X.every((v, i) => Number.isNaN(v) || v === filled[i])) return null;
    return fitted.diagnostics();
  }

  /** A warning as a sentence, without PATworks' identifier at its end. */
  const withoutId = (text) => String(text).replace(/ \(patworks:[\w:]+\)$/, "");

  /** T² and Q of both sets: { ofFit (whether cal holds the rows of the fit), limits, confidence, warnings, calibration, test: rows by id }. */
  async function outlierStatistics(fitted, cal, test, ids, heldBack) {
    if (typeof fitted.diagnostics !== "function") throw new PatworksError("UNSUPPORTED_MODEL", "T² and Q need a fitted model with components, pls() or pcr().");
    // (A model that left out rows without a reference, missingY: "omit", has its own limits for the others alone.)
    const own = ids && !fitted.numOmittedRows ? await ownStatistics(fitted, cal, ids) : null;
    const sameRows = own !== null || Boolean(ids && fitted.numOmittedRows && (await ownStatistics(fitted, cal, fitted.calibration.ids)));
    const ours = own ?? (await fitted.diagnostics(cal));
    // (robustPls(), svr() and gaussianProcess() have diagnostics() of another kind.)
    if (!ours.limits || !Array.isArray(ours.rows)) throw new PatworksError("UNSUPPORTED_MODEL", `T² and Q with their limits need pls() or pcr(); what diagnostics() of ${fitted.modelType ?? "this model"} gives is of another kind, and is not in this report.`);
    const theirs = test ? await fitted.diagnostics(test) : null;
    const byId = (result) => new Map((result?.rows ?? []).map((row) => [row.id, row]));
    const warnings = [...new Set([...(ours.warnings ?? []), ...(heldBack ? [] : theirs?.warnings ?? [])])].map(withoutId);
    return { ofFit: own !== null, sameRows, limits: ours.limits, confidence: ours.confidence, warnings, calibration: byId(ours), test: byId(theirs) };
  }

  /** Whether more samples of the test set are outside than chance explains: a probability below 1 %, each of them outside with 1 - confidence² (excessOutside in calibration.m). */
  function excessOutside(outside, n, confidence) {
    const k = outside.length;
    const p = 1 - confidence ** 2;
    const tail = binomialTail(k, n, p);
    const limits = `${percent(confidence)} T² ${n === 1 ? "and" : "or"} Q limits set on the calibration data`;
    if (n === 1) return [tail < 0.01, k === 0 ? `The one test sample is inside the ${limits}.` : `The one test sample (${outside[0]}) is outside one of the ${limits}; a single sample does so by chance with probability ${sprintfG(p, 2)}.`];
    const chance = `${k} of ${n} test samples ${isAre(k)} outside the ${limits}; about ${sprintfG(100 * p, 3)} % (${sprintfG(n * p, 2)} samples) are expected by chance`;
    return [tail < 0.01, k === 0 ? `${chance}.` : `${chance}, and ${k} or more has probability ${sprintfG(tail, 2)} (binomial; flag below 0.01): ${listed(outside)}.`];
  }

  // ---- the checks (checks() in calibration.m)

  function slopeAndBias(rows, pooled, heldBack, units, add) {
    const least = 3;
    const number = (v) => sprintfG(v, 3);
    const [inTest, inCV] = ["test", "cross-validation"].map((set) => rows.find((row) => row.set === set));
    if (inTest && inTest.n < least) add("slope and bias", false, `Slope and bias are not checked on the test set: it has only ${countOf(inTest.n, "sample with a reference value", "samples with reference values")} (at least ${least} are needed).`);
    const row = [inTest, inCV].find((one) => one?.n >= least);
    if (!row) {
      if (!inTest && pooled) add("slope and bias", false, "Slope and bias are not checked: the repeated or partial predictions of this cross-validation are not independent samples.");
      else if (!inTest && !inCV) add("slope and bias", false, `Slope and bias are not checked: they need ${heldBack ? "the test results" : "a test set"} or cross-validation (calibration predictions are fitted to the reference).`);
      else if (!inTest) add("slope and bias", false, `Slope and bias are not checked: the cross-validated predictions have fewer than ${least} reference values.`);
      return;
    }
    const { set, slope, slopeSE: se, bias } = row;
    const off = Math.abs(slope - 1);
    const said = `The slope of the ${set} predictions (${number(slope)}) differs from 1 by ${number(off)}, `;
    if (!Number.isFinite(slope) || !Number.isFinite(se)) add("slope", false, `Slope is not checked on the ${set} predictions: it needs reference values that differ, and the ${row.n} values are all equal.`);
    else if (off > 2 * se + 1e-12) add("slope", true, `${said}more than 2 standard errors (SE ${number(se)}): predictions are compressed or stretched relative to the reference.`);
    else add("slope", false, `${said}within 2 standard errors (SE ${number(se)}).`);
    const seBias = row.sep / Math.sqrt(row.n);
    const beyond = Math.abs(bias) > 2 * seBias;
    add("bias", beyond, `The bias of the ${set} predictions (${number(bias)}${units}) is ${beyond ? "more than 2 standard errors from 0" : "within 2 standard errors of 0"} (SEP/√n = ${number(seBias)}${units}).`);
  }

  function outsideLimits(statistics, cal, test, reason, add) {
    if (!statistics) {
      add("T² and Q", false, `T² and Q are not available for this model: ${reason}`);
      return;
    }
    const { limits, confidence, ofFit, warnings } = statistics;
    const limit = ofFit ? limits.t2Calibration : limits.t2;
    // (Without one of the limits there is no such probability.)
    if (![limits.t2, limit, limits.q].every(Number.isFinite)) {
      add("T² and Q", false, `The samples are not held against the limits of T² and Q. ${warnings.join(" ")}`.trim());
      return;
    }
    const outside = (rows, ids) => ids.filter((id) => rows.get(id).beyond);
    const k = outside(statistics.calibration, cal.ids).length;
    const number = (v) => sprintfG(v, 4);
    add("calibration samples outside", false, `${k} of ${countOf(cal.rows, "calibration sample")} ${isAre(k)} outside the ${percent(confidence)} T² limit for ${ofFit ? "calibration" : "new"} samples (${number(limit)}) or the Q limit (${number(limits.q)}); about ${percent(1 - confidence)} per limit are expected by chance.${ofFit ? ` The T² limit for new samples is ${number(limits.t2)}.` : ""}`);
    if (!test) return;
    const [excess, sentence] = excessOutside(outside(statistics.test, test.ids), test.rows, confidence);
    add("test samples outside", excess, sentence);
  }

  // ---- the model in words (summary() of Pipeline.m, modelSettings.m)

  /** PATworks' names of the models that contract.js knows by another one. */
  const MODEL_NAMES = { pls1: "PLS", pcr: "PCR", mlr: "MLR", knnRegression: "KNN", cls: "CLS", pacls: "PACLS" };
  const within = (group, name) => (group ? `${group}, ${name}` : name);

  /** The steps of a fitted model in their order, [{ step, group }]: those of a branch, a view or a member after what holds them, a correction or an interval after its model. */
  function stepsOf(fitted, group = "") {
    const rows = [];
    const visit = (steps, at) =>
      walkSteps(steps, (step, branch) => {
        const here = branch ? within(at, `branch ${branch}`) : at;
        rows.push({ step, group: here });
        (step.views ?? []).forEach((view, k) => visit(view, within(here, `view ${k + 1}`)));
      });
    if (Array.isArray(fitted.steps)) visit(fitted.steps, group);
    else {
      if (fitted.members) fitted.members.forEach((member, k) => rows.push(...stepsOf(member, within(group, `member ${k + 1}`))));
      else if (innerOf(fitted)) rows.push(...stepsOf(innerOf(fitted), group));
      const op = fitted.members ? "PredictionEnsemble" : fitted.trainingIds ? "SplitConformalRegressor" : fitted.statistics?.ids ? "BiasCorrectedRegressor" : fitted.modelType ?? "a model of its own";
      rows.push({ step: { op, ...(fitted.options ?? fitted.template?.options) }, group });
    }
    return rows;
  }

  /** The value of an option in few words (shortText in modelSettings.m). */
  function settingText(value) {
    const list = ArrayBuffer.isView(value) ? Array.from(value) : Array.isArray(value) ? value.flat(2) : [value];
    const one = (v) => (v === null || v === undefined || v === "" || Number.isNaN(v) ? "not set" : v === Infinity ? "∞" : v === -Infinity ? "−∞" : typeof v === "number" ? sprintfG(v, 6) : typeof v === "function" ? `the function ${v.name || "without a name"}` : typeof v === "object" ? null : String(v));
    const parts = list.map(one);
    const text = !list.length ? "not set" : parts.includes(null) ? (Array.isArray(value) ? `[${countOf(value.length, "item")}]` : ArrayBuffer.isView(value?.values) ? `[${value.values.length} values]` : `{${Object.keys(value).join(", ")}}`) : list.length > 4 && list.every((v) => typeof v !== "string") ? `[${list.length} values]` : parts.join(typeof list[0] === "string" ? ", " : " ");
    return text.length > 80 ? `${whole(text.slice(0, 80))}…` : text;
  }

  /** The options of a step by the names a script gives them; `all`: those it was left to fill in too. */
  function settingsOf(step, all) {
    let options = step;
    if (all && stepName(step.op)) {
      try {
        [options] = resolveSteps([step]);
      } catch {
        options = step; // (one that the engine describes with its data alone)
      }
    }
    return Object.entries(options)
      .filter(([key]) => !["op", "version", "branches", "views"].includes(key.toLowerCase()))
      .map(([key, value]) => [key[0].toLowerCase() + key.slice(1), settingText(value)]);
  }

  /** What a report says of a fitted model: { text, steps: [{ step, name, settings, group }], settings: [{ step, name, setting, value }] }. */
  function describedModel(fitted) {
    const all = stepsOf(fitted);
    const nameOf = ({ op }) => MODEL_NAMES[op] ?? stepName(op) ?? String(op);
    const main = all.filter(({ group }) => group === "").map(({ step }) => nameOf(step));
    const components = (innerOf(fitted) ?? fitted).components ?? null;
    return {
      text: main.join(" + ") + (components === null || typeof components === "object" ? "" : ` (${countOf(components, "component")})`),
      steps: all.map(({ step, group }, k) => ({ step: k + 1, name: nameOf(step), settings: settingsOf(step, false).map(([key, value]) => `${key}: ${value}`).join("; "), group })),
      settings: all.flatMap(({ step }, k) => settingsOf(step, true).map(([setting, value]) => ({ step: k + 1, name: nameOf(step), setting, value }))),
    };
  }

  /** The predictions of a test set whose results are held back. A refusal names rows, not what a column holds. */
  async function predictHidden(fitted, test) {
    try {
      return await fitted.predict(test);
    } catch (error) {
      const ids = Array.isArray(error?.details?.ids) ? ` for ${listed(error.details.ids.map(String))}` : "";
      throw new PatworksError(error?.code ?? "PREDICT_FAILED", `The model could not predict the test set${ids}. The reason is not given while its results are held back: predict(test) says it.`);
    }
  }

  /**
   * The evidence of a report of a calibration (patworks.report.calibration) as
   * data: everything that its page says, before there is a page. The model is
   * not refitted: every number comes from its predictions.
   *
   * fitted: a fitted regression model or pipeline; cal: the calibration
   * samples; test: a test set, or null.
   * options: crossValidation (of crossValidate(), nestedValidate() or a search),
   * response (its name or its place from 0, where cal has several), units (those of cal), groupColumn (which column
   * groups the samples), confirmation (as in a recipe: with testResultsShown
   * false the results of the test set are held back).
   *
   * Returns { response: { name, unit, together (how many the model predicts) },
   * model: { text, steps, settings, given, used (variables) }, metrics (a row per
   * set), primary (the set that SEP, bias, slope, Syx and R² are taken from),
   * sets (name, size and ranges),
   * samples (a row per sample), limits (of T² and Q, or null), groups, checks:
   * [{ rule, flagged, sentence }], crossValidationNote, seeds, said: [{ of, text }] (warnings
   * of the fit, the predictions and the cross-validation), exposures (the log of
   * the test set, or null), heldBack, notShown, warnings }.
   */
  async function calibrationEvidence(fitted, cal, test, options = {}) {
    const NAME = "report.calibration()";
    onlyOptions(NAME, options, ["crossValidation", "response", "units", "groupColumn", "confirmation"]);
    checkFitted(NAME, fitted);
    checkSets(NAME, cal, test);
    return evidenceOf(NAME, fitted, ...stable([cal, test ?? null, options]));
  }

  /** calibrationEvidence() of data that nobody can change any more. */
  async function evidenceOf(NAME, fitted, cal, test, options) {
    const chosen = chosenResponse(cal, options.response ?? 0);
    cal = chosen.cal;
    const { units = cal.responseUnit ?? "", groupColumn = "" } = options;
    for (const [option, value] of [["units", units], ["groupColumn", groupColumn]]) if (typeof value !== "string") throw new PatworksError("INVALID_OPTION", `${option} of ${NAME} must be a text; got ${shown(value)}.`);
    const confirmation = confirmationOf(NAME, options.confirmation);
    const heldBack = confirmation.heldBack && Boolean(test);
    if (confirmation.heldBack && cal.roles?.includes("test")) throw reportError("Data", `cal holds ${countOf(cal.roles.filter((role) => role === "test").length, "row")} with the role "test", and the results of the test set are held back: give the calibration rows alone (data.role("calibration")).`);

    // From here on nothing sees the results of a test set that is held back.
    const forModel = heldBack ? withoutResults(test, true) : test;
    if (heldBack) test = withoutResults(test, false);
    const inBoth = test ? rowsInBoth(cal, test) : [];
    if (heldBack && inBoth.length) throw reportError("Data", `cal holds the spectra of ${countOf(inBoth.length, "test sample")} (${listed(inBoth.map((k) => test.ids[k]))}), and the results of the test set are held back: give a calibration set without them.`);
    const ids = fittedIds(fitted);
    const known = ids && new Set(ids);
    const learntFrom = learntIds(fitted);
    const calibrationIds = new Set(cal.ids);
    // (A model that has learnt from the test references tells them with its predictions.)
    const learnt = test ? test.ids.filter((id) => learntFrom.has(id) && !calibrationIds.has(id)) : [];
    if (heldBack && learnt.length) throw reportError("Data", `The model was fitted on ${countOf(learnt.length, "row")} with the ${learnt.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(learnt)}), and the results of the test set are held back: give a model that is fitted on the calibration set alone.`);
    const cv = crossValidated(NAME, options.crossValidation, chosen);
    // (sbc() is fitted on spectra without the analyte: their response is another one.)
    const ofModel = (predictions) => valuesOf(fitted.modelType === "SBC" ? { ...predictions, responseName: "" } : { values: predictions.values, responseName: fitted.responseName, responseNames: fitted.responseNames }, "The model", chosen);
    ofModel({ values: [] }); // (a model of another response is refused before anything is computed)
    const groupChecks = [];
    const groups = groupSummary(cal, forModel, groupColumn, cv, heldBack, (rule, flagged, sentence) => groupChecks.push({ rule, flagged, sentence }));

    const notShown = [];
    const warnings = [];
    /** What `run` gives, or null and the reason in notShown: one item that fails does not lose the report (guarded.m, failureReason.m). */
    const guarded = async (item, run) => {
      try {
        return await run();
      } catch (error) {
        const expected = error?.code === "UNSUPPORTED_MODEL";
        // (A message can quote a column of the test samples.)
        const message = heldBack && !expected ? "its message is not given while the test results are held back" : String(error?.message ?? error).replace(/\s+/g, " ").trim();
        const id = error?.details?.id ?? error?.code ?? error?.name ?? "no identifier";
        notShown.push({ item, reason: expected ? message : `it could not be produced because of an unexpected error (${id}): ${message}`, expected });
        if (!expected) warnings.push(`${item} could not be produced because of an unexpected error and is replaced by a note: ${message} (patworks:report:BlockFailed)`);
        return null;
      }
    };

    const ofCal = await fitted.predict(cal);
    const ofTest = test ? await (heldBack ? predictHidden(fitted, forModel) : fitted.predict(forModel)) : null;
    const predicted = ofModel(ofCal);
    const testPredicted = ofTest && ofModel(ofTest);
    const reference = test ? (heldBack ? { y: test.y, unit: "", note: "" } : testReferences(chosen, test)) : { y: new Float64Array(0), unit: "", note: "" };
    const said = [
      ...(fitted.warnings ?? []).map((text) => ({ of: "the fit", text })),
      ...(ofCal.warnings ?? []).map((text) => ({ of: "the predictions of the calibration set", text })),
      ...(ofTest?.warnings ?? []).slice(0, heldBack ? 1 : undefined).map((text) => ({ of: "the predictions of the test set", text: heldBack ? "there are warnings, which are not given while the test results are held back" : text })),
      ...(cv?.warnings ?? []).map((text) => ({ of: "the cross-validation", text })),
    ].map(({ of, text }) => ({ of, text: withoutId(text) }));
    const pooled = cv?.pooled ? metricsRow("cross-validation", "RMSECV", cv.pooled.rows.map((i) => cal.y[i]), cv.pooled.values) : null;
    const rows = [
      metricsRow("calibration", "RMSEC", cal.y, predicted),
      cv?.values ? metricsRow("cross-validation", "RMSECV", cal.y, cv.values) : null,
      test ? metricsRow("test", "RMSEP", reference.y, testPredicted) : null,
    ].filter(Boolean);
    if (rows[0]?.set !== "calibration") throw reportError("NoResponse", "cal has no sample with both a reference value and a prediction.");
    const primary = rows.at(-1);
    let crossValidationNote = "";
    if (pooled) {
      const used = new Set(cv.pooled.rows.filter((i, k) => Number.isFinite(cal.y[i]) && Number.isFinite(cv.pooled.values[k]))).size;
      crossValidationNote = `RMSECV and RPDCV use ${countOf(pooled.n, "pooled prediction pair")} for ${countOf(used, "distinct calibration row")}. Each valid prediction contributes once. The reference SD is ${sprintfG(pooled.referenceSD, 5)}. Repeated predictions are not independent samples. Row plots and sample diagnostics require one held-out prediction per row.`;
    } else if (cv?.pooled) crossValidationNote = "Cross-validation supplied neither one prediction per row nor complete pooled pairs. RMSECV and RPDCV are not reported.";

    const sameIds = known && known.size === cal.rows && cal.ids.every((id) => known.has(id)) ? ids : null;
    const statistics = await guarded("T² and Q of the samples", () => outlierStatistics(fitted, cal, forModel, sameIds, heldBack));
    const sameRows = statistics?.sameRows ?? Boolean(sameIds);

    const checks = [];
    const add = (rule, flagged, sentence) => checks.push({ rule, flagged, sentence: capital(sentence) });
    const suffix = units ? ` ${units}` : "";
    if (heldBack) {
      add("test results", false, "Held back: the test references were not used for this report.");
      notShown.push({ item: "RMSEP and the checks against the test references", reason: "held back: the test references were not used for this report", expected: true });
    } else if (reference.note) add("test results", false, `RMSEP and the test-set checks are not reported: ${reference.note}.`);
    if (ids && !sameRows) add("rows of the fit", true, "These are not the rows the model was fitted on: what is called calibration here, RMSEC too, is of the rows given to this report.");
    else if (!ids) add("rows of the fit", false, `This model (${fitted.modelType ?? "of its kind"}) does not record the rows it was fitted on, so the report cannot tell whether cal holds them${heldBack ? ", nor whether it has learnt from the test samples" : ""}.`);
    if (fitted.numOmittedRows) add("rows without a reference", false, `The model left out ${countOf(fitted.numOmittedRows, "row")} without a reference value (missingY: "omit"); its limits for calibration samples are of the others alone, so all samples are held against those for new ones here.`);
    const doubts = [fitted, innerOf(fitted), ...(fitted.members ?? [])].flatMap((one) => one?.doubts ?? []);
    if (doubts.length) add("doubts about the fit", true, `The numbers of this model are in doubt: ${[...new Set(doubts)].join("; ")}.`);
    if (learnt.length) add("test samples in the fit", true, `The model was fitted on ${countOf(learnt.length, "row")} with the ${learnt.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(learnt)}): for these the test is not independent.`);
    if (inBoth.length) add("test samples in calibration", true, `${countOf(inBoth.length, "test sample")} ${isAre(inBoth.length)} in the calibration set too, with the same spectrum (${listed(inBoth.map((k) => test.ids[k]))}): for these the test is not independent.`);
    if (units && reference.unit && cal.responseUnit && reference.unit !== cal.responseUnit && rows.some(({ set }) => set === "test")) add("units", true, `The reference values of the test set are in ${reference.unit}, those of the calibration set in ${cal.responseUnit}: they are compared as they are.`);
    const [used, asked] = [fitted.components ?? null, cv?.components ?? null];
    if (used !== null && asked !== null && JSON.stringify(used) !== JSON.stringify(asked)) add("components", true, `The cross-validation is of ${asked} components, the model has ${used}: RMSECV is not that of this model.`);
    slopeAndBias(rows, pooled, heldBack, suffix, add);
    const missing = [["SEP", primary.sep], ["slope", primary.slope], ["Syx", primary.syx], ["R²", primary.r2]].filter(([, value]) => !Number.isFinite(value)).map(([name]) => name);
    if (missing.length) add("statistics", false, `${missing.join(", ")} of the ${primary.set} set cannot be computed from its ${countOf(primary.n, "reference value")} (too few, or all equal) and ${missing.length === 1 ? "is" : "are"} shown as –.`);
    outsideLimits(statistics, cal, test, notShown.find(({ item }) => item === "T² and Q of the samples")?.reason, add);
    const inTest = test ? finite(reference.y) : [];
    if (inTest.length) {
      const [low, high] = [smallest(finite(cal.y)), largest(finite(cal.y))];
      const beyond = inTest.filter((v) => v < low || v > high).length;
      const span = `(${sprintfG(low, 3)}${suffix} to ${sprintfG(high, 3)}${suffix})`;
      add("reference range", beyond > 0, beyond === 0 ? `All test reference values lie inside the calibration range ${span}.` : beyond === 1 ? `1 test sample has a reference value outside the calibration range ${span}: its prediction is an extrapolation.` : `${beyond} test samples have reference values outside the calibration range ${span}: their predictions are extrapolations.`);
    }

    const setRow = (set, data, y) => ({ set, name: data.name ?? "", n: data.rows, responseMin: finite(y).length ? smallest(finite(y)) : NaN, responseMax: finite(y).length ? largest(finite(y)) : NaN, axisMin: smallest(data.axis), axisMax: largest(data.axis), variables: data.cols });
    const sampleRows = (set, data, y, values, byId, more = () => ({})) =>
      data.ids.map((id, i) => {
        const row = byId?.get(id);
        return { id, set, reference: y[i], predicted: values[i], ...more(i), ...(row ? { t2: row.t2, q: row.q, outside: row.beyond } : {}) };
      });
    return {
      response: { name: chosen.name, unit: units, together: fitted.responseNames?.length ?? 1 },
      model: { ...((await guarded("Steps of the fitted model", async () => describedModel(fitted))) ?? { text: fitted.modelType ?? "a model of its own", steps: [], settings: [] }), given: cal.cols, used: fitted.outputAxis?.length ?? null },
      // The order of the sets is that of the page: calibration, cross-validation, test.
      metrics: [rows[0], ...(pooled ? [pooled] : []), ...rows.slice(1)],
      primary: primary.set,
      sets: [setRow("calibration", cal, cal.y), ...(test ? [setRow("test", test, reference.y)] : [])],
      samples: [...sampleRows("calibration", cal, cal.y, predicted, statistics?.calibration, (i) => (cv?.values ? { crossValidated: cv.values[i] } : {})), ...(test ? sampleRows("test", test, reference.y, testPredicted, statistics?.test) : [])],
      limits: statistics && { confidence: statistics.confidence, t2: statistics.limits.t2, t2Calibration: statistics.limits.t2Calibration, q: statistics.limits.q, ofFit: statistics.ofFit },
      groups, checks: [...checks, ...groupChecks], crossValidationNote, seeds: cv?.seeds ?? [], said, exposures: confirmation.exposures, heldBack, notShown, warnings,
    };
  }

  // ----------------------------------------- the report of a calibration, as a page

  /** The sections of a calibration's report that are here, in their order; and those that PATworks has besides, with why they are not. */
  const SECTIONS = ["summary", "data", "pipeline", "performance", "provenance"];
  const LATER = {
    preprocessing: "pictures are not drawn yet; Pipeline lists the steps",
    selection: "it is not in this report yet; a search given as crossValidation is used for its cross-validation alone",
    diagnostics: "it is not in this report yet; T² and Q of every sample are under Performance",
    interpretation: "it is not in this report yet; use vip() and the coefficients of the model",
    uncertainty: "it is not in this report yet; bootstrapPLS() gives it as numbers",
  };
  const NO_PICTURES = "pictures are not drawn yet; the numbers behind them are in the table of the samples";
  const HELD_BACK = "Held back: the test references were not used for this report.";

  function sectionsAsked(name, sections) {
    if (sections === undefined) return new Set(SECTIONS);
    const list = typeof sections === "string" ? [sections] : sections;
    if (!Array.isArray(list) || !list.length) throw badOption(`sections of ${name} must be a list of ${SECTIONS.map(shown).join(", ")}; got ${shown(sections)}.`);
    for (const section of list) {
      if (Object.hasOwn(LATER, section)) throw badOption(`sections of ${name}: ${section} is not here yet (PATworks has it). There are ${SECTIONS.join(", ")}.`);
      if (!SECTIONS.includes(section)) throw badOption(`sections of ${name} must be of ${SECTIONS.map(shown).join(", ")}; got ${shown(section)}.`);
    }
    return new Set(list);
  }

  /** The name of a set with its size (describeSet in calibration.m). */
  const describedSet = (set) => (set ? `${set.name ? `${set.name} (` : ""}n = ${set.n}${set.name ? ")" : ""}` : "none");

  /** Which error estimates that of future samples, naming only the sets that the report has (errorGuide in calibration.m). */
  function errorGuide(has, heldBack) {
    if (has("test")) return "RMSEP on the test set estimates the error on future samples, RMSEC is optimistic";
    if (has("cross-validation")) return "RMSECV estimates the error on future samples of the kind in the calibration set (it is not an independent test), RMSEC is optimistic";
    return `RMSEC is optimistic because it is computed on the samples the model was fitted to, and this report has ${heldBack ? "the test results held back" : "no test reference values"} and no cross-validation to estimate the error on future samples`;
  }

  /** The tiles of the Summary, { name: value } and their labels (summaryCard in calibration.m). */
  function summaryCard({ metrics, primary, sets }, units) {
    const suffix = units ? ` (${units})` : "";
    const [calibration, test] = sets;
    const main = metrics.find((row) => row.set === primary);
    const tiles = [
      ["NumCalibration", "n calibration", calibration.n],
      ...(test ? [["NumTest", "n test", test.n]] : []),
      ...metrics.flatMap((row) => [[row.metric, `${row.metric}${suffix}`, row.rmse], [row.rpdLabel, `${row.rpdLabel} (SD/RMSE)`, row.rpd]]),
      ["SEP", `SEP${suffix}`, main.sep], ["Bias", `Bias${suffix}`, main.bias], ["Slope", "Slope", main.slope], ["Syx", `Syx${suffix}`, main.syx], ["R2", "R²", main.r2],
    ];
    return [Object.fromEntries(tiles.map(([name, , value]) => [name, value])), tiles.map(([, label]) => label)];
  }

  /** The log of the test set as rows: what an entry holds besides these is not printed. */
  function useOfTestSet(exposures) {
    const text = (value) => (["string", "number", "boolean"].includes(typeof value) ? String(value) : "");
    return exposures.map((entry) => ({ Time: text(entry.at), What: text(entry.how), Model: text(entry.model), "Copied from": `${text(entry.imported)}${entry.conflict ? " (differs from this browser's own entry of that time)" : ""}` }));
  }

  /**
   * The report of a fitted regression model (patworks.report.calibration): its
   * errors, the checks that raise flags, the data, the steps and where it all
   * comes from, as one page. The model is not refitted. `fitted`, `cal` and
   * `test` (null for none) and the options crossValidation, response, units,
   * groupColumn and confirmation as for calibrationEvidence(); and
   *   title     ("Calibration report: <response>"), author, notes (a text or a
   *             list of lines, as addText() takes them; under the checks)
   *   sections  which of SECTIONS (all)
   * Returns a content (see the top of this file) that also has metrics, checks
   * [{ rule, flagged, sentence }] and warnings (items that failed).
   */
  async function calibration(fitted, cal, test, options = {}) {
    const NAME = "report.calibration()";
    onlyOptions(NAME, options, ["crossValidation", "response", "units", "groupColumn", "confirmation", "title", "author", "notes", "sections"]);
    checkFitted(NAME, fitted);
    checkSets(NAME, cal, test);
    const [author, title] = [textGiven(`author of ${NAME}`, options.author), titleOf(NAME, options, null)];
    const { notes = [] } = options;
    const lines = Array.isArray(notes) ? [...notes] : [notes];
    if (!lines.every((line) => typeof line === "string")) throw badOption(`notes of ${NAME} must be a text or a list of lines; got ${shown(notes)}.`);
    const asked = sectionsAsked(NAME, options.sections);
    const { crossValidation, response, units: given, groupColumn, confirmation } = options;
    const own = stable([cal, test ?? null, { crossValidation, response, ...(given === undefined ? {} : { units: given }), ...(groupColumn === undefined ? {} : { groupColumn }), confirmation }]);
    const e = await evidenceOf(NAME, fitted, ...own);
    // From here on the page has the evidence, and of the data cal alone: what is held back is not at hand.
    return calibrationPage(e, own[0], { title, author, lines, asked, engineBuild: await buildId().catch(() => "unavailable") });
  }

  function calibrationPage(e, cal, { title, author, lines, asked, engineBuild }) {
    const { heldBack, response, metrics, groups } = e;
    const [calibrationSet, testSet] = e.sets;
    const { unit } = response;
    const [suffix, bracket] = unit ? [` ${unit}`, ` (${unit})`] : ["", ""];
    const has = (set) => metrics.some((row) => row.set === set);
    const wide = !(cal.cols <= 20 && /^(?:variable(?: index)?)?$/i.test(cal.axisName ?? ""));
    const [one, many] = wide ? ["spectrum", "spectra"] : ["sample", "variable profiles"];
    const axis = `${cal.axisName || "variable"}${cal.axisUnit ? ` (${cal.axisUnit})` : ""}`;
    const label = `${response.name}${bracket}`;
    const { builder, put, content, created } = draft({
      title: title ?? `Calibration report: ${response.name}`, author,
      subtitle: [e.model.text, calibrationSet.name, heldBack ? HELD_BACK : ""].filter(Boolean).join("  ·  "),
    });
    const note = (text) => builder.addText(text, { style: "note" });
    /** A text with names in it: nothing in it is a mark. */
    const plain = (text) => put({ kind: "sentences", style: "note", lead: text, items: [] });
    const list = (lead, items) => put({ kind: "sentences", style: "normal", lead, items });
    /** What the evidence lacks, once, in the first section that the page has. */
    const missing = () => {
      for (const { item, reason, expected } of e.notShown.splice(0)) builder.addNotShown(item, reason, { expected });
    };

    if (asked.has("summary")) {
      builder.addSection("Summary");
      plain(`How to read: the errors are in the response units${suffix}; ${errorGuide(has, heldBack)}, and every flag below states the rule that raised it.`);
      const [card, labels] = summaryCard(e, unit);
      builder.addMetrics(card, { caption: "Model performance", labels });
      if (e.crossValidationNote) note(e.crossValidationNote);
      builder.addKeyValue(
        ["Model", "Response", "Calibration data", "Test data", "SEP, bias, slope, Syx and R² from"],
        [e.model.text, `${label}${response.together > 1 ? `; the model predicts ${response.together} responses together, and this report is of this one` : ""}`, describedSet(calibrationSet), `${describedSet(testSet)}${heldBack ? "; results held back" : ""}`, e.primary],
      );
      builder.addText("**Checks**");
      list("", e.checks);
      if (lines.some((line) => line.trim())) builder.addText(["**Notes**", "", ...lines]);
      missing();
      if (asked.size === SECTIONS.length) builder.addNotShown(["Pictures", ...Object.keys(LATER).map((section) => (section === "selection" ? "Model selection" : capital(section)))], [NO_PICTURES, ...Object.values(LATER)]);
    }

    if (asked.has("data")) {
      builder.addSection("Data");
      note(`How to read: the table gives the range of the response and of the axis of each set${has("test") ? "; check that the test range lies inside the calibration range" : ""}.`);
      missing();
      builder.addTable(e.sets.map((set) => ({ Set: set.set, N: set.n, ResponseMin: set.responseMin, ResponseMax: set.responseMax, AxisMin: set.axisMin, AxisMax: set.axisMax, NumVariables: set.variables })), { caption: `Samples, response and axis range per set (response: ${label}; axis: ${axis})` });
      if (groups.table) builder.addTable(groups.table.map((row) => ({ Group: row.group, Calibration: row.calibration, ...("test" in row ? { Test: row.test } : {}) })), { caption: `Samples per group (${groups.column}) and set`, maxRows: 60 });
      if (heldBack) plain(HELD_BACK);
      else if (testSet && !has("test")) plain(`No test reference values for ${label}: ${e.checks.find(({ rule }) => rule === "test results")?.sentence ?? "there are none."}`);
    }

    if (asked.has("pipeline")) {
      builder.addSection("Pipeline");
      note(`How to read: the steps run in this order on every new ${one}; each was fitted together with the model and is reused unchanged for prediction.`);
      missing();
      builder.addTable(e.model.steps.map(({ step, name, settings, group }) => ({ Step: step, Name: name, Settings: settings, ...(e.model.steps.some((other) => other.group) ? { Group: group } : {}) })), { caption: "Steps of the fitted model", maxRows: 100 });
      if (e.model.used !== null) plain(`The ${many} have ${countOf(e.model.given, "variable")}; ${countOf(e.model.used, "value")} of each ${one} ${e.model.used === 1 ? "reaches" : "reach"} the model.`);
      const fit = e.said.filter(({ of }) => of === "the fit");
      if (fit.length) list("What the fit warned of", fit.map(({ text }) => ({ flagged: false, sentence: text })));
    }

    if (asked.has("performance")) {
      builder.addSection("Performance");
      note("How to read: predictions should follow the reference with a slope near 1 and a bias near 0, and their errors (prediction − reference) should show no pattern. Check whether errors of this size are acceptable for the intended use.");
      missing();
      if (heldBack) plain(HELD_BACK);
      builder.addMetrics(
        metrics.map((row) => ({ Set: row.set, Metric: row.metric, N: row.n, RMSE: row.rmse, SEP: row.sep, Bias: row.bias, R2: row.r2, Slope: row.slope, Intercept: row.intercept, Syx: row.syx, SlopeSE: row.slopeSE, RPDLabel: row.rpdLabel, ReferenceSD: row.referenceSD, RPD: row.rpd })),
        { caption: `Prediction metrics per set (errors in the response units${suffix}; SlopeSE = Syx / sqrt(sum((y - mean(y))²)); RPD = ReferenceSD / RMSE)` },
      );
      note("RPD is the sample SD of each set's reference values divided by its RMSE (SD/RMSE). RPDC uses fitted pairs, RPDCV uses out-of-fold pairs and RPDP uses held-out pairs. Compare reference ranges and sample counts before comparing ratios.");
      if (e.crossValidationNote) note(e.crossValidationNote);
      const rest = e.said.filter(({ of }) => of !== "the fit");
      if (rest.length) list("Warnings", rest.map(({ of, text }) => ({ flagged: false, sentence: `${capital(of)}: ${text}` })));
      const crossed = e.samples.some((row) => "crossValidated" in row);
      const scale = magnitude(e.samples.map((row) => row.reference));
      builder.addTable(
        e.samples.map((row) => ({
          SampleID: row.id, Set: row.set, Reference: row.reference, Predicted: row.predicted, ...(crossed ? { CrossValidated: row.crossValidated ?? NaN } : {}), Error: cleaned(row.predicted - row.reference, scale),
          ...(e.limits ? { T2: row.t2, Q: row.q, Outside: row.outside } : {}),
        })),
        { caption: `Predicted against reference, for each sample${bracket}: Error = Predicted − Reference${e.limits ? `; Outside: beyond the ${percent(e.limits.confidence)} limit of T² or Q (T² ${e.limits.ofFit ? `${sprintfG(e.limits.t2Calibration, 4)} for calibration and ` : ""}${sprintfG(e.limits.t2, 4)} for ${e.limits.ofFit ? "test" : "all"} samples; Q ${sprintfG(e.limits.q, 4)})` : ""}`, maxRows: 200 },
      );
    }

    const crossValidation = e.crossValidationNote || (has("cross-validation") ? "supplied result (out-of-fold predictions), as given by the caller" : "none");
    const provenance = {
      Generator: `PATworks Online, API version ${API_VERSION}`, EngineBuild: engineBuild, Created: created, CalibrationData: describedSet(calibrationSet), TestData: describedSet(testSet), TestResultsHeldBack: heldBack,
      Model: e.model.text, ModelRefitted: false, CrossValidation: crossValidation, Seeds: e.seeds, DataProvenance: Object.fromEntries(Object.entries(cal.source ?? {}).filter(([, value]) => typeof value === "string" && value.trim() !== "")),
    };
    if (asked.has("provenance")) {
      builder.addSection("Provenance");
      note("How to read: what produced this report, so that it can be reproduced.");
      missing();
      const data = Object.entries(provenance.DataProvenance);
      builder.addKeyValue(
        ["Software", "Engine build", "Report created (UTC)", "Calibration data", "Test data", "Model", "Model refitted", "Cross-validation", "Random seeds", ...(data.length ? data.map(([key]) => `Data ${key}`) : ["Data provenance"])],
        [provenance.Generator, engineBuild, created, provenance.CalibrationData, provenance.TestData, e.model.text, "no: predictions use the supplied fitted model", crossValidation, e.seeds.length ? e.seeds.join("; ") : "none recorded in the supplied results", ...(data.length ? data.map(([, value]) => value) : ["not recorded"])],
        { caption: "Software, data and model" },
      );
      if (testSet) {
        builder.addSection("Use of the test set", { level: 2 });
        if (heldBack) plain(HELD_BACK);
        if (e.exposures === null) builder.addText("No log was given; this report cannot say how often these results had been looked at.");
        else {
          builder.addText("The page's own log: models whose test results it showed, and scripts run while they were hidden. Scripts run after that are not in it, nor is a look at the results outside the page.");
          if (e.exposures.length) builder.addTable(useOfTestSet(e.exposures), { caption: `Entries of the log (${e.exposures.length})`, maxRows: e.exposures.length });
          else builder.addText("The log has no entry.");
        }
      }
      builder.addSection("Settings", { level: 2 });
      if (e.model.settings.length) builder.addTable(e.model.settings.map(({ step, name, setting, value }) => ({ Step: step, Name: name, Setting: setting, Value: value })), { caption: "Settings of every step: its options and their values in this model (given or left at the default; nothing that a fit produces is listed)", maxRows: 120 });
      else builder.addText("The steps of this model take no options, so there are no settings to list.");
    }
    return content({ name: `calibration-report${heldBack ? "-blind" : ""}.html`, heldBack, provenance, metrics: metrics.map((row) => ({ ...row })), checks: e.checks, warnings: e.warnings });
  }

  return { calibration, calibrationEvidence, create, writeMethodPerformanceReport };
}

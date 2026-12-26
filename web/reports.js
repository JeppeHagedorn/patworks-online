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

export function functions({ API_VERSION, Dataset, PatworksError, REPORT_STYLE, escapeHTML, findColumn, numbersOf, onlyOptions, scoreResponse, shown, sprintfG, stable, writtenApart }) {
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
   * it }.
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

    function content({ name = "report.html", heldBack = false, ...more } = {}) {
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
      };
      return { name, html, files: { "report.html": html, "report.json": settingsFile(summary), ...files }, tables: Object.keys(files), figures: [], notShown: notShown.map((entry) => ({ ...entry })), heldBack, ...more };
    }
    return { builder, put, content };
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
    if (!("responseName" in fitted) || !fitted.axis) throw reportError("Model", `${name} takes a fitted regression model, which predicts one value for each spectrum of a dataset; this ${fitted.modelType ?? "object"} does not.`);
  }

  function checkSets(name, cal, test) {
    for (const [what, data] of [["cal", cal], ["test", test]]) {
      if (what === "test" && (data === null || data === undefined)) continue;
      if (!(data instanceof Dataset)) throw reportError("Data", `${what} of ${name} must be a dataset${what === "test" ? ", or null for none" : ""}; got ${shown(data)}.`);
    }
    if (test && test.cols !== cal.cols) throw reportError("Data", `test has ${test.cols} variables; cal has ${cal.cols}.`);
  }

  /** The option `response`, 0 or the name of the reference values: a dataset has one response so far. */
  function checkResponse(cal, response) {
    if (response !== 0 && !(typeof response === "string" && nameKey(response) === nameKey(cal.responseName))) {
      throw reportError("NoResponse", typeof response === "string" ? `cal has no response ${shown(response)} (it has ${shown(cal.responseName ?? "")}).` : `response must be 0 or a name; got ${shown(response)}.`);
    }
    if (!cal.y.some(Number.isFinite)) throw reportError("NoResponse", "cal has no reference values.");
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
   * model alone.
   */
  function withoutResults(test, forModel) {
    const { name, axis, axisName, axisUnit, responseName, responseUnit, X, ids, roles, sourceRows, groups, groupName, samples } = test;
    return new Dataset({ name, axis, axisName, axisUnit, responseName, responseUnit, X, y: new Float64Array(ids.length).fill(NaN), ids, roles, sourceRows, source: {}, ...(forModel ? { groups, groupName, samples } : {}) });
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

  /** The reference values of the test set, matched by the name of the response, or why there are none (alignResponses.m). */
  function testReferences(cal, test) {
    if (!test.y.some(Number.isFinite)) return { y: test.y, note: "the test set has no reference values" };
    const [ours, theirs] = [nameKey(cal.responseName), nameKey(test.responseName)];
    if (ours && theirs && ours !== theirs) return { y: new Float64Array(test.rows).fill(NaN), note: `the test set has no response named "${cal.responseName}" (it has ${test.responseName})` };
    return { y: test.y, note: "" };
  }

  // ---- the cross-validation

  /**
   * What the option crossValidation holds: { values, a prediction of each row of
   * cal, or null; pooled, those of repeated or partial splits with their rows;
   * splits, a list of { train, test } (positions) or null; components }.
   */
  function crossValidated(name, given, cal) {
    if (given === undefined || given === null) return null;
    const refuse = (message) => reportError("CrossValidation", message);
    if (given instanceof Promise) throw refuse(`crossValidation of ${name} is still running: write await in front of crossValidate().`);
    // (A search keeps the folds, its best cross-validation the predictions.)
    const cv = given.bestCV ? { ...given.bestCV, foldIds: given.foldIds, splits: given.splits } : given;
    const { predictions, pooledPredictions, pooledSampleIndices } = Object(cv);
    const values = (p) => (Array.isArray(p?.values) || ArrayBuffer.isView(p?.values)) && Array.isArray(p.ids) && p.ids.length === p.values.length;
    if (!values(predictions) && !(values(pooledPredictions) && Array.isArray(pooledSampleIndices))) throw refuse(`crossValidation of ${name} must be the result of crossValidate() or nestedValidate() for a regression model, or of a search; got ${typeof given === "object" ? "an object without its predictions" : shown(given)}.`);
    const other = nameKey((predictions ?? pooledPredictions).responseName);
    if (other && nameKey(cal.responseName) && other !== nameKey(cal.responseName)) throw mismatch(`The cross-validation predicts "${(predictions ?? pooledPredictions).responseName}", and the reference values of cal are "${cal.responseName}".`);
    const out = { values: null, pooled: null, splits: splitsOf(cv, cal), components: cv.components ?? null };
    if (values(predictions)) {
      if (predictions.ids.length !== cal.rows) throw refuse(`The cross-validation has ${predictions.ids.length} predictions for ${cal.rows} calibration samples.`);
      const at = predictions.ids.findIndex((id, i) => id !== cal.ids[i]);
      if (at >= 0) throw refuse(`The cross-validation is of other samples than cal, or of the same in another order: its sample ${at + 1} is ${predictions.ids[at]}, that of cal ${cal.ids[at]}.`);
      return { ...out, values: predictions.values };
    }
    if (pooledSampleIndices.length !== pooledPredictions.values.length || !pooledSampleIndices.every((row, k) => Number.isInteger(row) && cal.ids[row] === pooledPredictions.ids[k])) throw refuse("The pooled predictions of the cross-validation are not of the samples of cal.");
    return { ...out, pooled: { rows: pooledSampleIndices, values: pooledPredictions.values } };
  }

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

  /** The ids of the rows a model was fitted on; null for one that does not keep them. */
  const fittedIds = (fitted) => fitted.trainIds ?? (fitted.trainingIds && fitted.calibrationIds ? [...fitted.trainingIds, ...fitted.calibrationIds] : null);

  /** T² and Q of the rows the model was fitted on, against the limits for them; null when `cal` holds other spectra under their ids. */
  async function ownStatistics(fitted, cal, ids) {
    const ordered = ids.every((id, i) => id === cal.ids[i]) ? cal : cal.select(ids);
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

  /** T² and Q of both sets: { ofFit (whether cal holds the rows of the fit), limits, confidence, warnings, calibration, test: rows by id }. */
  async function outlierStatistics(fitted, cal, test, ids) {
    if (typeof fitted.diagnostics !== "function") throw new PatworksError("UNSUPPORTED_MODEL", "T² and Q need a fitted model with components, pls() or pcr().");
    const own = ids ? await ownStatistics(fitted, cal, ids) : null;
    const [ours, theirs] = [own ?? (await fitted.diagnostics(cal)), test ? await fitted.diagnostics(test) : null];
    const byId = (result) => new Map((result?.rows ?? []).map((row) => [row.id, row]));
    const warnings = [...new Set([...(ours.warnings ?? []), ...(theirs?.warnings ?? [])])].map((text) => text.replace(/ \(patworks:[\w:]+\)$/, ""));
    return { ofFit: Boolean(own), limits: ours.limits, confidence: ours.confidence, warnings, calibration: byId(ours), test: byId(theirs) };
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

  /**
   * The evidence of a report of a calibration (patworks.report.calibration) as
   * data: everything that its page says, before there is a page. The model is
   * not refitted: every number comes from its predictions.
   *
   * fitted: a fitted regression model or pipeline; cal: the calibration
   * samples; test: a test set, or null.
   * options: crossValidation (of crossValidate(), nestedValidate() or a search),
   * response (0 or its name), units (those of cal), groupColumn (which column
   * groups the samples), confirmation (as in a recipe: with testResultsShown
   * false the results of the test set are held back).
   *
   * Returns { response: { name, unit }, metrics (a row per set), primary (the set
   * that SEP, bias, slope, Syx and R² are taken from), sets (size and ranges),
   * samples (a row per sample), limits (of T² and Q, or null), groups, checks:
   * [{ rule, flagged, sentence }], crossValidationNote, exposures (the log of the
   * test set, or null), heldBack, notShown, warnings }.
   */
  async function calibrationEvidence(fitted, cal, test, options = {}) {
    const NAME = "report.calibration()";
    onlyOptions(NAME, options, ["crossValidation", "response", "units", "groupColumn", "confirmation"]);
    checkFitted(NAME, fitted);
    checkSets(NAME, cal, test);
    [cal, test, options] = stable([cal, test ?? null, options]);
    const { response = 0, units = cal.responseUnit ?? "", groupColumn = "" } = options;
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
    const calibrationIds = new Set(cal.ids);
    // (A model that has learnt from the test references tells them with its predictions.)
    const learnt = test && known ? test.ids.filter((id) => known.has(id) && !calibrationIds.has(id)) : [];
    if (heldBack && learnt.length) throw reportError("Data", `The model was fitted on ${countOf(learnt.length, "row")} with the ${learnt.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(learnt)}), and the results of the test set are held back: give a model that is fitted on the calibration set alone.`);
    const cv = crossValidated(NAME, options.crossValidation, cal);
    checkResponse(cal, response);
    // (sbc() is fitted on spectra without the analyte: their response is another one.)
    const [ours, theirs] = [nameKey(cal.responseName), fitted.modelType === "SBC" ? "" : nameKey(fitted.responseName)];
    if (ours && theirs && ours !== theirs) throw mismatch(`The model predicts "${fitted.responseName}", and the reference values of cal are "${cal.responseName}".`);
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
        const message = String(error?.message ?? error).replace(/\s+/g, " ").trim();
        const id = error?.details?.id ?? error?.code ?? error?.name ?? "no identifier";
        notShown.push({ item, reason: expected ? message : `it could not be produced because of an unexpected error (${id}): ${message}`, expected });
        if (!expected) warnings.push(`${item} could not be produced because of an unexpected error and is replaced by a note: ${message} (patworks:report:BlockFailed)`);
        return null;
      }
    };

    const predicted = (await fitted.predict(cal)).values;
    const testPredicted = test ? (await fitted.predict(forModel)).values : null;
    const reference = test ? (heldBack ? { y: test.y, note: "" } : testReferences(cal, test)) : { y: new Float64Array(0), note: "" };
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
    const statistics = await guarded("T² and Q of the samples", () => outlierStatistics(fitted, cal, forModel, sameIds));
    const ofFit = statistics?.ofFit ?? Boolean(sameIds);

    const checks = [];
    const add = (rule, flagged, sentence) => checks.push({ rule, flagged, sentence: capital(sentence) });
    const suffix = units ? ` ${units}` : "";
    if (heldBack) {
      add("test results", false, "Held back: the test references were not used for this report.");
      notShown.push({ item: "RMSEP and the checks against the test references", reason: "held back: the test references were not used for this report", expected: true });
    } else if (reference.note) add("test results", false, `RMSEP and the test-set checks are not reported: ${reference.note}.`);
    if (ids && !ofFit) add("rows of the fit", true, "These are not the rows the model was fitted on: what is called calibration here, RMSEC too, is of the rows given to this report.");
    else if (!ids) add("rows of the fit", false, `This model (${fitted.modelType ?? "of its kind"}) does not record the rows it was fitted on, so the report cannot tell whether cal holds them.`);
    if (learnt.length) add("test samples in the fit", true, `The model was fitted on ${countOf(learnt.length, "row")} with the ${learnt.length === 1 ? "ID of a test sample" : "IDs of test samples"} (${listed(learnt)}): for these the test is not independent.`);
    if (inBoth.length) add("test samples in calibration", true, `${countOf(inBoth.length, "test sample")} ${isAre(inBoth.length)} in the calibration set too, with the same spectrum (${listed(inBoth.map((k) => test.ids[k]))}): for these the test is not independent.`);
    if (test && units && test.responseUnit && cal.responseUnit && test.responseUnit !== cal.responseUnit && rows.some(({ set }) => set === "test")) add("units", true, `The reference values of the test set are in ${test.responseUnit}, those of the calibration set in ${cal.responseUnit}: they are compared as they are.`);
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

    const setRow = (set, data, y) => ({ set, n: data.rows, responseMin: finite(y).length ? smallest(finite(y)) : NaN, responseMax: finite(y).length ? largest(finite(y)) : NaN, axisMin: smallest(data.axis), axisMax: largest(data.axis), variables: data.cols });
    const sampleRows = (set, data, y, values, byId, more = () => ({})) =>
      data.ids.map((id, i) => {
        const row = byId?.get(id);
        return { id, set, reference: y[i], predicted: values[i], ...more(i), ...(row ? { t2: row.t2, q: row.q, outside: row.beyond } : {}) };
      });
    return {
      response: { name: ours ? cal.responseName : "Response 1", unit: units },
      // The order of the sets is that of the page: calibration, cross-validation, test.
      metrics: [rows[0], ...(pooled ? [pooled] : []), ...rows.slice(1)],
      primary: primary.set,
      sets: [setRow("calibration", cal, cal.y), ...(test ? [setRow("test", test, reference.y)] : [])],
      samples: [...sampleRows("calibration", cal, cal.y, predicted, statistics?.calibration, (i) => (cv?.values ? { crossValidated: cv.values[i] } : {})), ...(test ? sampleRows("test", test, reference.y, testPredicted, statistics?.test) : [])],
      limits: statistics && { confidence: statistics.confidence, t2: statistics.limits.t2, t2Calibration: statistics.limits.t2Calibration, q: statistics.limits.q, ofFit },
      groups, checks: [...checks, ...groupChecks], crossValidationNote, exposures: confirmation.exposures, heldBack, notShown, warnings,
    };
  }

  return { calibrationEvidence, create, writeMethodPerformanceReport };
}

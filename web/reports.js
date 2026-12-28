// Reports as one file to save (pw.writeMethodPerformanceReport, and those that
// you build with pw.report.create): a page that holds its tables and asks for
// nothing from elsewhere, and the same tables as files. patworks.js loads this file with the first call. The report of a result
// computes nothing: it shows what the result it is given holds. Those of a fitted
// model are in report-models.js, on what is here. No DOM.
//
// The first part is what every report shares. A report is a content:
//   { name       what to call the page when it is saved
//     html       the page
//     files      { name: text }: the page (index.html, or report.html of a built
//                one), what it holds as JSON (settings.json, report.json), the CSV files.
//                That of the numbers of a large figure is written when it is read first: so
//                put files together with filesOf(), as { ...files } reads all of them
//     tables     the names of the CSV files, in PATworks' order
//     figures    [{ id, caption, width, figure, dataFiles }]: those of pw.plots that it
//                has. No picture is made here, as neither a script nor Node can: where
//                each belongs the page says so, between two marks (figureHTML()), and
//                save(name, content) in the Script cell puts them there (report-pictures.js)
//     notShown   [{ item, reason, expected }]: what the reader should know is not in it
//     heldBack   true when results of test samples were kept out of it }

/** A CSV file above this is not put into the page as well. */
const MAX_LINK = 2e6;
/** The numbers of a figure are in the page up to this: those of all spectra would be several times as long as the report. */
const MAX_FIGURE_LINK = 2e5;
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
/**
 * The style of figures (extraStyle in PATworks' Report.m): a frame is as wide as
 * its picture, and on paper both are on one page. One that may take little of the
 * page keeps a width at which its letters can be read. A picture that would be
 * too high for paper has another one for it (report-pictures.js, which knows the 150 mm), as wide as the paper
 * whatever the figure may take of the page.
 */
const FIGURE_STYLE = `<style>
figure{margin-left:0;width:fit-content}figure img{margin:0}figcaption{width:0;min-width:100%}figure{min-width:min(100%,22rem)}.pw-paper{display:none}
@media (max-width:52rem){figure{max-width:100%!important;padding:.5rem}}
@media print{figure{break-inside:avoid;box-shadow:none;padding:4pt}figure img{max-height:150mm;width:auto}figure:has(.pw-paper){max-width:100%!important}.pw-screen{display:none}.pw-paper{display:block}.pw-paper+.pw-paper{margin-top:4mm}.pw-note{break-after:avoid}.pw-data{display:none}}
</style>`;

/** Half of a character pair, which no file can hold, as the sign for an unreadable one. */
export const whole = (text) => text.replace(/[\ud800-\udfff]/gu, "\ufffd");

/** A file as a property of `files` that make() writes when it is read first. */
function fileLater(name, make) {
  let text;
  const get = () => (text ??= make());
  // (What a script puts in its place is a file as any other.)
  const set = function (value) { Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true }); };
  return { get, set, enumerable: true, configurable: true };
}

/** Several { name: text } as one, without reading those that are not written yet; also of files that were frozen. `named`: what a file is called there. */
export function filesOf(parts, named = (name) => name) {
  const all = {};
  for (const files of parts) {
    for (const [name, one] of Object.entries(Object.getOwnPropertyDescriptors(files))) Object.defineProperty(all, named(name), one.get ? fileLater(named(name), one.get) : { ...one, writable: true, configurable: true });
  }
  return all;
}
/** Whether a file is written already. */
const isWritten = (files, name) => !Object.getOwnPropertyDescriptor(files, name).get;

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

export function functions({ API_VERSION, PatworksError, REPORT_STYLE, escapeHTML, onlyOptions, plots, shown, sprintfG, stable }) {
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
  function linkTo(name, text, words = name, attributes = "", most = MAX_LINK) {
    const data = text.length > most ? text : encodeURIComponent(text);
    return data.length > most ? null : `<a${attributes} download="${escapeHTML(name)}" href="data:text/${name.endsWith(".json") ? "plain" : "csv"};charset=utf-8,${data}">${escapeHTML(words)}</a>`;
  }
  const tooLong = (text) => `too long for this page (${(text.length / 1e6).toFixed(1)} million characters); it is a file of its own`;

  /** The files of a report as links; one too long for that is named. */
  const fileList = (files) => Object.entries(files).map(([name, text]) => `<li>${linkTo(name, text) ?? `${escapeHTML(name)}: ${tooLong(text)}`}</li>`);

  /** The top of a page, up to its body. */
  const headOf = (title, ...more) => [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHTML(title)}</title>`,
    REPORT_STYLE,
    MORE_STYLE,
    ...more.filter(Boolean),
    "</head><body>",
  ];

  /** A content: `body` is a list of lines, already escaped; `files` without the page; `drawn`: what drawnFigures() gives. */
  function contentOf({ name, title, body, files, tables, drawn, heldBack = false }) {
    const { figures, notShown } = drawn;
    const html = whole(
      [
        ...headOf(title, figures.length ? FIGURE_STYLE : ""),
        `<h1>${escapeHTML(title)}</h1>`,
        ...body,
        ...drawn.html,
        ...(notShown.length ? ["<h2>Not shown</h2>", "<ul>", ...notShown.map(({ item, reason }) => `<li>${escapeHTML(item)}: ${escapeHTML(reason)}</li>`), "</ul>"] : []),
        `<div class="files"><h2>Evidence and settings</h2><p>Every table with all its digits, as a file to save:</p><ul>`,
        ...fileList(files),
        "</ul></div></body></html>",
      ].join("\n") + "\n",
    );
    return { name, html, files: filesOf([{ "index.html": html }, files, drawn.files]), tables, figures, notShown, heldBack };
  }

  const settingsFile = (options) => `${whole(JSON.stringify(options, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2))}\n`;

  function titleOf(name, { title }, usual) {
    if (title === undefined) return usual;
    if (typeof title !== "string" || !title.trim()) throw new PatworksError("INVALID_OPTION", `title of ${name} must be a text; got ${shown(title)}.`);
    return title;
  }

  // ------------------------------------------------- a report that you build

  const REPORT_CODES = { NoSection: "INVALID_INPUT", Metrics: "INVALID_INPUT", KeyValue: "INVALID_INPUT", NotShown: "INVALID_INPUT", Figure: "INVALID_INPUT", Model: "INVALID_INPUT", NotFitted: "INVALID_INPUT", NotRegression: "UNSUPPORTED_MODEL", NotClassifier: "UNSUPPORTED_MODEL", NoClasses: "NO_CLASSES", Data: "INVALID_INPUT", NoResponse: "MISSING_RESPONSE", CrossValidation: "INVALID_INPUT", Search: "INVALID_INPUT", Bootstrap: "INVALID_INPUT", TooFewSamples: "TOO_FEW_ROWS", GroupColumn: "NO_COLUMN" };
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

  // ---- figures

  /**
   * A copy of a figure of pw.plots, or a refusal by `name`. What of it the page
   * cannot draw is found when it draws (faultOf() in figure.js, which is not loaded for this).
   */
  function figureGiven(name, figure) {
    const no = (why) => reportError("Figure", `${name} takes one figure that pw.plots makes, as in await pw.plots.spectra(cal); ${why}.`);
    if (typeof figure?.then === "function") throw no("this one is still being made: write await in front of it");
    if (!isRecord(figure) || !Number.isInteger(figure.figure) || !Array.isArray(figure.panels) || !figure.panels.length) throw no(`got ${Array.isArray(figure) ? "a list" : isRecord(figure) ? "an object that is none" : shown(figure)}`);
    const { says, tables = [] } = figure;
    if (typeof says !== "string" || !Array.isArray(tables) || !tables.every((table) => Array.isArray(table?.columns) && typeof table.name === "string")) throw no("this one has no sentence that says what it shows, or a table without columns");
    const seen = new Map(); // (a list that a mark and a table share stays one)
    const copy = (value, path) => {
      if (typeof value === "function" || typeof value === "symbol" || typeof value?.then === "function") throw no(`a figure holds numbers, text and lists, and ${path} is none of these`);
      if (value === null || typeof value !== "object") return value;
      if (seen.has(value)) return seen.get(value);
      if (ArrayBuffer.isView(value) || value instanceof Date) {
        const own = value instanceof Date ? new Date(value) : value.slice();
        seen.set(value, own);
        return own;
      }
      const own = Array.isArray(value) ? [] : {};
      seen.set(value, own);
      for (const key of Object.keys(value)) own[key] = copy(value[key], `${path}.${key}`);
      return own;
    };
    return copy(figure, "figure");
  }

  /**
   * The numbers of a figure as CSV files, one for each of its tables: { name: text }.
   * `count`: which figure of the report it is. One that is too long for the page (a
   * cell takes three characters of a link or more) is not written before it is read.
   */
  function figureFiles({ tables = [] }, count) {
    const stem = `figure-${String(count).padStart(2, "0")}-data`;
    const files = {};
    const cell = (value) => (typeof value === "number" ? sprintfG(value, 15) : typeof value === "boolean" ? String(Number(value)) : csvText(dated(value ?? "")));
    tables.forEach(({ name, columns, matrix }, k) => {
      const wide = matrix?.columns.length ?? 0;
      const head = [...columns.map((column) => csvText(column.name)), ...Array.from(matrix?.columns ?? [], csvText)];
      const length = columns[0]?.values.length ?? 0;
      const rows = () => Array.from({ length }, (_, i) => [...columns.map(({ values }) => cell(values[i])), ...Array.from({ length: wide }, (__, j) => cell(matrix.values[i * wide + j]))]);
      const word = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const file = `${stem}${k ? `-${word}` : ""}.csv`;
      const own = Object.hasOwn(files, file) ? `${stem}-${k + 1}.csv` : file;
      const write = () => whole([head, ...rows()].map((cells) => `${cells.join(",")}\n`).join(""));
      Object.defineProperty(files, own, 3 * length * head.length > MAX_FIGURE_LINK ? fileLater(own, write) : { value: write(), writable: true, enumerable: true, configurable: true });
    });
    return files;
  }

  function widthGiven(what, width = 100) {
    if (typeof width === "number" && width >= 1 && width <= 100) return width;
    throw badOption(`width of ${what} must be a number from 1 to 100, percent of the page; got ${shown(width)}.`);
  }

  /** A figure as a report has it, with its files: [{ id, caption, width, figure, dataFiles }, { name: text }]. */
  function numbered({ figure, caption, width }, count) {
    const files = figureFiles(figure, count);
    return [{ id: `figure-${count}`, caption, width, figure, dataFiles: Object.keys(files) }, files];
  }

  /**
   * A figure on the page. Between its two marks the picture belongs; until the
   * page of PATworks Online puts it there, the report says that it is missing.
   * (Nothing that a user writes can be such a mark: "<" is escaped.)
   */
  function figureHTML({ id, caption, width, dataFiles }, files) {
    const links = dataFiles.map((name, k) => (isWritten(files, name) ? linkTo(name, files[name], k ? name : "Plotted data (CSV)", ' class="pw-data"', MAX_FIGURE_LINK) : null));
    // (For who reads the file, who has not the script: said once.)
    const apart = dataFiles.filter((_, k) => links[k] === null).length;
    const told = apart ? [`<span class="pw-data">${apart < dataFiles.length ? "The other plotted numbers" : "The plotted numbers"} are too many for this page.</span>`] : [];
    const numbers = dataFiles.length ? ` Its numbers are in ${dataFiles.join(", ")}.` : "";
    return [
      `<figure id="${id}" style="max-width:${width}%">`,
      `<!--${id}--><p class="pw-note">The picture is not in this copy of the report: PATworks Online draws it when a script in its Script cell saves the report itself, save(report.name, report).${numbers}</p><!--/${id}-->`,
      `<figcaption>${[...(caption ? [escapeHTML(caption)] : []), ...(links.length ? [[...links.filter(Boolean), ...told].join(" ")] : [])].join("<br>")}</figcaption></figure>`,
    ];
  }

  /**
   * The figures that a ready report has: `wanted`, a list of { caption, width, make }.
   * Gives { figures, files, html (their lines on the page), notShown }: one that cannot be
   * made leaves its reason there, and the report has the others.
   */
  async function drawnFigures(wanted) {
    const [figures, notShown] = [[], []];
    let files = {};
    for (const { caption, width, make } of wanted) {
      try {
        const [entry, own] = numbered({ figure: await make(), caption, width }, figures.length + 1);
        figures.push(entry);
        files = filesOf([files, own]);
      } catch (error) {
        const reason = String(error?.message ?? error).replace(/ \(patworks:[\w:]+\)$/, "");
        if (error?.code === "LOAD_FAILED") {
          notShown.push({ item: "Figures", reason, expected: true });
          break;
        }
        notShown.push({ item: `Figure: ${caption}`, reason, expected: false });
      }
    }
    return { figures, files, html: figures.flatMap((one) => figureHTML(one, files)), notShown };
  }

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
    figure: (_, { figure, files }) => figureHTML(figure, files),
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
      Figures: of("figure").map(({ caption, file }) => ({ Caption: caption, File: "", DataFile: file })),
    };
  }

  /**
   * A report under construction: { builder, what a script gets; put(block), for
   * a block that a script cannot make; nameFile(name), what the CSV file of the last
   * block is called; content(more), the content, `more` over it (`provenance` goes
   * into report.json; `page`: another name than report.html; `json`: [name, value],
   * another file than report.json); created, its time }.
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

    const nameFile = (name) => void (sections.at(-1).blocks.at(-1).file = name);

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
      /**
       * A figure of pw.plots. { caption, width: 100 }: how much of the page it may take,
       * in percent. Its numbers go with the report as CSV files; its picture is made when
       * a script in the Script cell saves the report itself, save(name, content).
       */
      addFigure(figure, options = {}) {
        onlyOptions("addFigure()", options, ["caption", "width"]);
        put({ kind: "figure", figure: figureGiven("addFigure()", figure), caption: textGiven("caption of addFigure()", options.caption), width: widthGiven("addFigure()", options.width) });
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

    function content({ name = "report.html", heldBack = false, provenance = null, page = "report.html", json = null, ...more } = {}) {
      const files = {};
      const figures = [];
      const ofFigures = [];
      const ofBlocks = sections.map(({ blocks }) =>
        blocks.map((block) => {
          const { kind, table, file: own } = block;
          if (kind === "figure") {
            const [figure, data] = numbered(block, figures.length + 1);
            figures.push(figure);
            ofFigures.push(data);
            return { name: figure.dataFiles[0] ?? "", figure, files: data };
          }
          if (kind !== "table" || !table.columns.length) return null;
          const file = { name: own ?? `table-${String(Object.keys(files).length + 1).padStart(2, "0")}.csv`, text: tableFile(table) };
          files[file.name] = file.text;
          return file;
        }),
      );
      const html = whole(
        [
          ...headOf(title, BUILT_STYLE, figures.length ? FIGURE_STYLE : ""),
          `<header><h1>${escapeHTML(title)}</h1>`,
          ...(subtitle ? [`<p class="pw-subtitle">${escapeHTML(subtitle)}</p>`] : []),
          `<p class="pw-meta">${author ? `${escapeHTML(author)}  ·  ` : ""}Created ${created}</p></header>`,
          ...(sections.length ? [`<nav class="pw-toc"><h2>Contents</h2><ol>`, ...sections.map(({ title: heading, level }, k) => `<li class="pw-level-${level}"><a href="#section-${k + 1}">${escapeHTML(heading)}</a></li>`), "</ol></nav>"] : []),
          ...sections.flatMap(({ title: heading, level, blocks }, k) => [`<section id="section-${k + 1}"><h${level + 1}>${escapeHTML(heading)}</h${level + 1}>`, ...blocks.flatMap((block, j) => BLOCKS[block.kind](block, ofBlocks[k][j])), "</section>"]),
          `<footer class="pw-meta">Generated by ${escapeHTML(generator)}.</footer></body></html>`,
        ].join("\n") + "\n",
      );
      const [jsonName, summary] = json ?? ["report.json", {
        Title: title, Subtitle: subtitle, Author: author, Created: created, Generator: generator,
        Sections: sections.map((section, k) => sectionJSON(section, ofBlocks[k].map((file) => file?.name ?? ""))),
        NotShown: notShown.map(({ section, item, identifier, reason, expected }) => ({ Section: section, Item: item, Identifier: identifier, Reason: reason, Expected: expected })),
        ...(provenance ? { Provenance: provenance } : {}),
      }];
      return { name, html, files: filesOf([{ [page]: html, [jsonName]: settingsFile(summary) }, files, ...ofFigures]), tables: Object.keys(files), figures, notShown: notShown.map((entry) => ({ ...entry })), heldBack, ...more };
    }
    return { builder, put, nameFile, content, created };
  }

  /**
   * An empty report to fill (patworks.report.Report): title ("PATworks
   * report"), options subtitle and author. Gives a builder: addSection(),
   * addText(), addTable(), addMetrics(), addKeyValue(), addFigure(), addNotShown(), each of
   * which takes a copy of what it is given, puts it at the end and gives the
   * builder back; content() gives the report (see the top of this file): one
   * page, report.json and CSV files with every table and the numbers of every figure. Nothing is written to a folder.
   */
  async function create(title = "PATworks report", options = {}) {
    const NAME = "report.create()";
    onlyOptions(NAME, options, ["subtitle", "author"]);
    return draft({ title: titleOf(NAME, { title }, title), subtitle: textGiven(`subtitle of ${NAME}`, options.subtitle), author: textGiven(`author of ${NAME}`, options.author) }).builder;
  }

  /**
   * A report with more figures: those of `given`, a list of { figure, caption, width
   * (100) }, in a section of their own before its last one, where its files or its
   * provenance stand; those of a second call are added to that section. `content`: what any function here gives, or
   * writeSpectralPrecisionReport() and writePairedModelReport(). Gives a new content;
   * the one given stays as it is, and so does its JSON file.
   */
  async function withFigures(content, given) {
    const NAME = "report.withFigures()";
    const bad = (why) => new PatworksError("INVALID_INPUT", `${NAME} takes what a report gives, { html, files, figures, ... }; ${why}.`);
    if (typeof content?.then === "function") throw bad("this one is still being made: write await in front of it");
    if (typeof content?.content === "function") throw bad("this one is still being built: give its content()");
    if (!isRecord(content) || typeof content.html !== "string" || !isRecord(content.files) || !Array.isArray(content.figures)) throw bad(`got ${isRecord(content) ? "an object that is none" : shown(content)}`);
    if (!Array.isArray(given) || !given.length) throw reportError("Figure", `${NAME} takes a list of figures, [{ figure, caption }]; got ${shown(given)}.`);
    const own = [];
    const figures = given.map((one, k) => {
      const at = `figure ${k + 1} of ${NAME}`;
      if (!isRecord(one) || "panels" in one) throw reportError("Figure", `${NAME} takes a list of { figure, caption }; ${isRecord(one) ? `at ${k + 1} is a figure by itself: write { figure: ..., caption: "..." }` : `got ${shown(one)} at ${k + 1}`}.`);
      onlyOptions(at, one, ["figure", "caption", "width"]);
      const [entry, data] = numbered({ figure: figureGiven(NAME, one.figure), caption: textGiven(`caption of ${at}`, one.caption), width: widthGiven(at, one.width) }, content.figures.length + k + 1);
      own.push(data);
      return entry;
    });
    const files = filesOf(own);
    const lines = figures.flatMap((one) => figureHTML(one, files));
    // The last heading, with what opens the part of the page that it is of.
    const { html: page } = content;
    const before = page.indexOf('<section id="section-figures">');
    const end = before < 0 ? -1 : page.indexOf("</section>", before);
    const heading = page.lastIndexOf("<h2");
    const at = end >= 0 ? end : heading < 0 ? page.lastIndexOf("</body>") : heading - /(?:<section id="section-\d+">|<div class="files">)?$/.exec(page.slice(0, heading))[0].length;
    if (at < 0) throw bad("the html of this one has neither a heading nor an end");
    const section = [
      '<section id="section-figures"><h2>Figures</h2>',
      ...(content.heldBack ? ['<p class="pw-note">A script added these figures to a report that holds the test results back. Whether they show any of them, the report cannot tell.</p>'] : []),
      ...lines,
      "</section>",
    ];
    let html = `${page.slice(0, at)}${(end >= 0 ? lines : section).join("\n")}\n${page.slice(at)}`;
    const [, next] = /^<section id="(section-\d+)">/.exec(page.slice(at)) ?? [];
    const entry = `<li class="pw-level-1"><a href="#${next}">`;
    if (next) html = html.replace(entry, () => `<li class="pw-level-1"><a href="#section-figures">Figures</a></li>\n${entry}`);
    if (!html.includes(FIGURE_STYLE)) html = html.replace("</head>", () => `${FIGURE_STYLE}\n</head>`);
    // (The page is among the files too.)
    const pages = Object.keys(content.files).filter((name) => isWritten(content.files, name) && content.files[name] === page);
    return { ...content, html, files: filesOf([content.files, Object.fromEntries(pages.map((name) => [name, html])), files]), figures: [...content.figures, ...figures] };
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
   * under its names, without the .mat file, and the numbers of its figures. N/E: not
   * estimable.
   *
   * options: title, the heading of the page and of its tab ("Analytical method
   * performance"; PATworks calls the tab "Method performance"); includePlots (true),
   * the figure of plots.methodPerformance() for each condition.
   */
  async function writeMethodPerformanceReport(assessment, options = {}) {
    const NAME = "writeMethodPerformanceReport()";
    onlyOptions(NAME, options, ["title", "includePlots"], ["includePlots"]);
    const title = titleOf(NAME, options, "Analytical method performance");
    const { includePlots = true } = options;
    const a = stable(assessment);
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
    const conditions = a.agreement.map(({ condition }) => condition);
    const drawn = await drawnFigures(includePlots ? conditions.map((condition) => ({ caption: `Measurement error and precision${conditions.length > 1 ? `: ${condition}` : ""}`, width: 100, make: () => plots.methodPerformance(a, { condition }) })) : []);
    return contentOf({ name: "method-performance.html", title, body, files, tables: names, drawn });
  }

  // ---------------------------- the figures of the writers in patworks.js

  /** What `includePlots: true` puts into these reports: the name to save it under, its page among the files, the place of the figures in the page, and these, of `result`, as drawnFigures() takes them. */
  const PICTURED = {
    // (Of several predictions PATworks draws the plan of the first alone.)
    precision: {
      name: "spectral-precision.html", page: "index.html",
      place: (html) => html.indexOf("<h2>", html.indexOf("<h2>Recommendation</h2>") + 1),
      figures: (result) => [...new Set(result.components.map(({ condition }) => condition))].map((condition, _, all) => {
        const planned = [...new Set(result.planning.filter((row) => row.condition === condition).map(({ quantity }) => quantity))];
        return { caption: `Spectral precision by source and scans per result${all.length > 1 ? `: ${condition}` : ""}${planned.length > 1 ? `; the plan is that of ${planned[0]}, those of the other responses are in planning.csv` : ""}`, width: 100, make: async () => {
          const figure = await plots.spectralPrecision(result, { condition, ...(planned.length > 1 ? { response: planned[0] } : {}) });
          // (That there are other conditions is told to who calls plots: a report has them all.)
          const note = figure.note?.replace(/ ?This is the condition .* with condition\./s, "").trim();
          return { ...figure, note: note || undefined };
        } };
      }),
    },
    // (Both panels of plotPairedModelComparison.m, each a figure by itself; a response without a pair has none.)
    comparison: {
      name: "comparison.html", page: "comparison.html",
      place: (html) => html.lastIndexOf("<h2>Evidence tables</h2>"),
      figures: (result) => result.summary.filter(({ pairs }) => pairs > 0).flatMap(({ response }) => [
        { caption: `Paired errors for ${response}`, width: 60, make: () => plots.comparison(result, { response }) },
        { caption: `Change in prediction error for ${response}`, width: 80, make: () => plots.comparison(result, { response, view: "groups" }) },
      ]),
    },
  };

  /**
   * The report `content` that writeSpectralPrecisionReport() ("precision") or
   * writePairedModelReport() ("comparison") made of `result`, with its figures where
   * PATworks has them. As it is saved as one file, its links hold the tables too.
   */
  async function withPlots(kind, content, result) {
    const { name, page, place, figures } = PICTURED[kind];
    const drawn = await drawnFigures(figures(result));
    const at = place(content.html);
    const missing = drawn.notShown.map(({ item, reason }) => `<p class="pw-note">Not shown (${escapeHTML(item)}): ${escapeHTML(reason)}</p>`);
    let html = whole(`${content.html.slice(0, at)}${[...drawn.html, ...missing, ""].join("\n")}${content.html.slice(at)}`).replace("</head>", () => `${FIGURE_STYLE}\n</head>`);
    const files = Object.fromEntries(Object.entries(content.files).map(([file, text]) => [file, whole(text)]));
    for (const [file, text] of Object.entries(files)) {
      const [before, after] = html.split(`<a href="${file}">`);
      if (after === undefined) continue;
      const end = after.indexOf("</a>");
      const words = after.slice(0, end);
      html = `${before}${linkTo(file, text, words) ?? `${words} (${file}): ${tooLong(text)}`}${after.slice(end + 4)}`;
    }
    return { name, ...content, html, files: filesOf([files, { [page]: html }, drawn.files]), figures: drawn.figures, notShown: drawn.notShown, heldBack: false };
  }

  // (The second line is for report-models.js.)
  return {
    create, withFigures, withPlots, writeMethodPerformanceReport,
    badOption, draft, reportError, settingsFile, textGiven, titleOf,
  };
}

// Reports as one file to save (pw.writeMethodPerformanceReport): a page that
// holds its tables and asks for nothing from elsewhere, and the same tables as
// files. patworks.js loads this file with the first call. Nothing is computed
// here: a report shows what the result it is given holds. No DOM.
//
// The first part is what every report shares. A report is a content:
//   { name       what to call the page when it is saved
//     html       the page
//     files      { name: text }: the page as index.html, settings.json, the CSV files
//     tables     the names of the CSV files, in PATworks' order
//     figures    []: pictures are not drawn yet
//     notShown   [{ item, reason, expected }]: what the reader should know is not in it
//     heldBack   true when results of test samples were kept out of it }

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

export function functions({ PatworksError, REPORT_STYLE, escapeHTML, onlyOptions, shown, sprintfG }) {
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

  function tableHTML({ columns, rows }) {
    const kind = ({ text, long }) => (long ? ' class="t long"' : text ? ' class="t"' : "");
    // (A long name may break before a capital.)
    const head = columns.map(({ name, ...column }) => `<th scope="col"${kind(column)}>${escapeHTML(name).replace(/([a-z])(?=[A-Z])/g, "$1<wbr>")}</th>`).join("");
    const cell = (row, column) => {
      const value = valueOf(row, column);
      return `<td${kind(column)}>${typeof value !== "number" ? escapeHTML(dated(value)) : Number.isNaN(value) ? (column.none ?? "N/E") : numberText(value)}</td>`;
    };
    return [`<div class="scroll" tabindex="0"><table><thead><tr>${head}</tr></thead><tbody>`, ...rows.map((row) => `<tr>${columns.map((column) => cell(row, column)).join("")}</tr>`), "</tbody></table></div>"];
  }

  /** The files of a report as links that hold them; one too long for that is named. */
  function fileList(files) {
    return Object.entries(files).map(([name, text]) => {
      const data = encodeURIComponent(text);
      if (data.length > MAX_LINK) return `<li>${escapeHTML(name)}: too long for this page (${(text.length / 1e6).toFixed(1)} million characters); it is a file of its own</li>`;
      return `<li><a download="${escapeHTML(name)}" href="data:text/${name.endsWith(".json") ? "plain" : "csv"};charset=utf-8,${data}">${escapeHTML(name)}</a></li>`;
    });
  }

  /** A content: `body` is a list of lines, already escaped; `files` without the page. */
  function contentOf({ name, title, body, files, tables, notShown, heldBack = false }) {
    const html = whole(
      [
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHTML(title)}</title>`,
        REPORT_STYLE,
        MORE_STYLE,
        "</head><body>",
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

  return { writeMethodPerformanceReport };
}

// The monitoring view (monitor.html): blend end point (moving-block SD),
// prediction control charts (EWMA, CUSUM, T² and Q) and the batch monitor.
// This file owns the controls, the charts, the exports and the code panels;
// every number comes from patworks.js, run in monitor-worker.js (one worker
// per card, so Stop on one card ends only its run).
//
// Blind mode: references the workbench hides now (blindStudies), or that the
// "Keep the references hidden" box hides, never leave the worker, so nothing
// computed from them can reach the page, its tables, code or exports.
//
// Text from files (ids, names, units, labels, messages) is only ever put on
// the page as text (textContent, text nodes), never as HTML: the view shares
// its origin with the workbench and its signed logs.

import { Chart, padded } from "./plot.js";
import { describePreprocess, isPreprocessToken, preprocessCalls, acceptMinusSign, fitNumberFields, undefinedLimits } from "./analysis.js";

const $ = (id) => document.getElementById(id);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const fixed = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const sig = (v, d = 4) => (v === 0 ? "0" : Number.isFinite(v) ? (Math.abs(v) >= 1e-3 && Math.abs(v) < 1e5 ? String(Number(v.toPrecision(d))) : v.toExponential(d - 1)) : "–");
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// ------------------------------------------------------------------ text on the page

/** An element with text (never HTML). */
function node(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}
const strong = (text, className) => node("strong", text, className);
const em = (text) => node("em", text);
/** Fill `el` with parts: strings become text nodes, elements are kept. */
function say(el, parts) {
  el.replaceChildren(...parts.filter((p) => p !== null && p !== undefined && p !== "").map((p) => (typeof p === "string" ? document.createTextNode(p) : p)));
}
/** A list: one item per array of parts. */
function sayList(el, items) {
  el.replaceChildren(
    ...items.map((parts) => {
      const li = document.createElement("li");
      say(li, parts);
      return li;
    }),
  );
}
/** A list of short lines. */
function sayLines(el, lines) {
  sayList(el, lines.map((line) => [line]));
}
/** A table of text cells: headers, then rows of strings; `selected(i)` marks a row. */
function fillTable(table, headers, rows, selected = () => false) {
  const head = document.createElement("thead");
  const tr = document.createElement("tr");
  for (const h of headers) tr.append(node("th", h));
  head.append(tr);
  const body = document.createElement("tbody");
  rows.forEach((cells, i) => {
    const row = document.createElement("tr");
    if (selected(i)) row.className = "selected";
    for (const c of cells) row.append(node("td", c));
    body.append(row);
  });
  table.replaceChildren(head, body);
}

// ------------------------------------------------------------------ blind mode

/**
 * The workbench's blind states, from its records in this browser (records.js,
 * "storage"; read only): `hidden` holds the studies whose test references are
 * hidden now (their own test set, or that of the split in use for them),
 * `splits` those of them whose split in use is the hidden one, `recorded`
 * every study with a record, `plain` whose study the file's own key is. In doubt a study is hidden: a hide this tab
 * still owes a record counts, and a record of a newer build is read by the
 * same fields.
 */
function blindStudies() {
  const plain = {}; // by file: the columns of the study under the file's own key, where the file does not say them (columns-card.js, noteOf)
  const kinds = ["logs:v4", "logs:v3", "exposures:v2", "exposures"]; // newest first: the first one there decides
  const records = new Map();
  const readJson = (storage, key) => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? "null");
      return value && typeof value === "object" ? value : null;
    } catch {
      return null;
    }
  };
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const m = /^patworks-online:(.+):(logs:v4|logs:v3|exposures:v2|exposures|columns:v1)$/.exec(localStorage.key(i) ?? "");
      if (!m) continue;
      if (m[2] === "columns:v1") {
        const { response = null, classes = null } = readJson(localStorage, m[0])?.plain ?? {};
        if (response ?? classes) plain[m[1]] = { plain: { response, classes } };
        continue;
      }
      const rank = kinds.indexOf(m[2]);
      const held = records.get(m[1]);
      if (held && held.rank <= rank) continue;
      const record = readJson(localStorage, m[0]);
      if (record) records.set(m[1], { rank, record });
    }
  } catch {
    // No storage: the workbench keeps no blind state either.
  }
  let owed = {};
  try {
    owed = readJson(sessionStorage, "patworks-online:owed-blind:v1") ?? {};
  } catch {
    // no storage
  }
  const isHidden = (key) => {
    if (Array.isArray(owed[key]) && owed[key].length) return true; // (only hides are kept there)
    const record = records.get(key)?.record;
    return record?.blind === true && record?.revealed !== true;
  };
  const keys = new Set([...records.keys(), ...Object.keys(owed)]);
  const hidden = new Set();
  const splits = new Set();
  // The split in use for a file is the latest split entry over its splits' logs (a split with no entry counts as in use).
  const latest = new Map();
  for (const key of keys) {
    const base = key.replace(/~split-[0-9a-f]{16}$/, "");
    if (base === key) {
      if (isHidden(key)) hidden.add(key);
      continue;
    }
    const log = records.get(key)?.record?.curation;
    const entries = (Array.isArray(log) ? log : []).filter((e) => e && !e.imported && /^split (applied|left)$/.test(e.action));
    const at = (e) => e.seq ?? Date.parse(e.at);
    const last = entries.reduce((a, b) => (a && (at(a) > at(b) || (at(a) === at(b) && String(a.at) > String(b.at))) ? a : b), null);
    const order = last ? at(last) : Infinity;
    const held = latest.get(base);
    if (!held || order > held.order || (order === held.order && isHidden(key))) latest.set(base, { key, order, applied: !last || last.action === "split applied" });
  }
  for (const [base, split] of latest) {
    if (split.applied && isHidden(split.key)) {
      hidden.add(base);
      splits.add(base);
    }
  }
  // The same file with other columns chosen is a study of its own there (`~read-…`), and here it is that file: hidden while any of
  // them is. Only now, once the split in use for each is known: a later split of another one, not hidden, would else decide.
  const withFile = (keys_) => [...new Set([...keys_].flatMap((key) => [key, key.replace(/~read-[0-9a-f]{16}$/, "")]))];
  // (Not in `recorded`: a record made with other columns does not say that this study was locked here. The worker looks there for the
  // key of the study that a saved analysis is of.)
  return { hidden: withFile(hidden), splits: withFile(splits), recorded: [...keys].map((key) => key.replace(/~split-[0-9a-f]{16}$/, "")), plain };
}

// ------------------------------------------------------------------ workers

let busyCount = 0;
function setBusy(delta) {
  busyCount += delta;
  if (busyCount > 0) document.body.dataset.busy = "1";
  else delete document.body.dataset.busy;
}

const stoppedError = () => Object.assign(new Error("Stopped."), { stopped: true });

/**
 * One card's worker and its jobs, run one at a time in the order asked
 * (an open asked during a fit waits for it rather than ending it).
 * run(job, progress) returns at once a promise of the result; stop() ends
 * the running job and drops the waiting ones (their promises reject with
 * { stopped: true }); a worker that fails to load or crashes is dropped and
 * the next job starts a new one. `onChange` hears every change of state.
 */
class Runner {
  constructor(name) {
    this.name = name;
    this.worker = null;
    this.ready = null;
    this.rejectReady = null;
    this.queue = [];
    this.current = null;
    this.seq = 0;
    this.listeners = [];
  }

  get busy() {
    return Boolean(this.current) || this.queue.length > 0;
  }

  get running() {
    return this.busy;
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  changed() {
    for (const listener of this.listeners) listener(this);
  }

  ensureWorker() {
    if (this.worker) return this.ready;
    const url = new URL("./monitor-worker.js", import.meta.url);
    // TEST ONLY (tools/check_monitor_page.mjs): a slow or failing engine start.
    const hooks = window.__patworksTestOnlyMonitorWorker;
    if (hooks?.loadDelayMs > 0) url.searchParams.set("testOnlyLoadDelayMs", String(hooks.loadDelayMs));
    if (hooks?.failLoads > 0) {
      hooks.failLoads--;
      url.searchParams.set("testOnlyFailLoad", "1");
    }
    const worker = new Worker(url, { type: "module" });
    this.worker = worker;
    this.ready = new Promise((resolve, reject) => {
      this.rejectReady = reject;
      worker.addEventListener("message", ({ data }) => {
        if (this.worker !== worker) return;
        if (data.type === "ready") resolve();
        else if (data.type === "load-failed") this.drop(worker, new Error(`The engine did not load in the worker: ${data.message}`));
        else if (this.current && data.seq === this.current.seq) {
          if (data.type === "progress") this.current.progress?.(data);
          else if (data.type === "result") this.settle(this.current, null, data.out);
          else if (data.type === "error") this.settle(this.current, Object.assign(new Error(data.message), { code: data.code, columns: data.columns, order: data.order, unquoted: data.unquoted }));
        }
      });
      worker.addEventListener("error", (event) => {
        if (this.worker === worker) this.drop(worker, new Error(`The worker failed: ${event.message || "it could not start"}.`));
      });
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  /** A worker that cannot be used (it failed to load, or crashed): gone; its job fails; the next job starts a new one. */
  drop(worker, error) {
    worker.terminate();
    if (this.worker !== worker) return;
    this.worker = null;
    this.rejectReady?.(error);
    if (this.current) this.settle(this.current, error);
  }

  run(job, progress) {
    return new Promise((resolve, reject) => {
      setBusy(1);
      this.queue.push({ seq: ++this.seq, job, progress, resolve, reject });
      this.changed();
      this.next();
    });
  }

  next() {
    if (this.current || !this.queue.length) return;
    const task = this.queue.shift();
    this.current = task;
    this.ensureWorker().then(
      () => {
        if (this.current !== task) return;
        try {
          this.worker.postMessage({ seq: task.seq, job: task.job, blind: blindStudies() }); // (read now, not when the job was asked)
        } catch (error) {
          this.settle(task, new Error(`The job could not be sent to the worker: ${error.message}`));
        }
      },
      (error) => this.settle(task, error),
    );
  }

  settle(task, error, out) {
    if (this.current !== task) return;
    this.current = null;
    setBusy(-1);
    if (error) task.reject(error);
    else task.resolve(out);
    this.changed();
    this.next();
  }

  stop() {
    const tasks = [...(this.current ? [this.current] : []), ...this.queue];
    this.current = null;
    this.queue = [];
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.rejectReady?.(stoppedError());
    }
    for (const task of tasks) {
      setBusy(-1);
      task.reject(stoppedError());
    }
    this.changed();
  }
}

const runners = { blend: new Runner("blend"), chart: new Runner("chart"), batch: new Runner("batch") };

const JOB_WORDS = { open: "reading files", blend: "finding the end point", replay: "the replay", calibration: "the calibration fit", chart: "the chart", batch: "the batch comparison" };
/** A status for a job asked now: `text`, or, when the card is busy, what it waits for. */
function waitingText(runner, text) {
  const current = runner.current?.job?.kind;
  return current ? `Waiting for ${JOB_WORDS[current] ?? "the running job"} to finish (or press Stop)…` : text;
}

// ------------------------------------------------------------------ charts

const critical = (canvas) => getComputedStyle(canvas).getPropertyValue("--critical").trim() || "#dc3c3d";
const logOf = (log) => (v) => (v === null || v === undefined || !Number.isFinite(v) ? null : log ? (v > 0 ? Math.log10(v) : null) : v);

/** A ring around the marked row's point. */
function ring(ctx, chart, X, Y) {
  ctx.beginPath();
  ctx.arc(X, Y, 8, 0, 2 * Math.PI);
  ctx.strokeStyle = chart.theme.ink;
  ctx.lineWidth = 2;
  ctx.stroke();
}

/**
 * A line chart over checks (or scans): model() gives { x, xLabel, yLabel,
 * log, series: [{ y, color, dash, points }], hlines: [{ y }],
 * marks: [{ index, y, kind: "alarm" | "hollow" | "end" }], band: [y0, y1]
 * (shaded, with its edges), describe(index) }.
 * The model is built once per update (not per value drawn). Tapping (or
 * pointing at) the chart selects the nearest check; its values are written
 * under the chart, so nothing depends on hovering.
 */
class SeriesChart {
  constructor(canvas, readout, model) {
    this.model = model;
    this.readout = readout;
    this.selected = null;
    this.marked = null; // the row marked (a tap, the table, Next flagged), ringed on the first series
    this.onMark = null; // told of a tap
    this.m = null;
    this.frame = 0;
    this.chart = new Chart(canvas, {
      margin: { left: 64, right: 16, top: 12, bottom: 42 },
      xLabel: () => this.m?.xLabel ?? "",
      yLabel: () => this.m?.yLabel ?? "",
      draw: (ctx, chart) => this.draw(ctx, chart),
      overlay: (ctx, chart) => this.overlay(ctx, chart),
      onClick: (position) => this.pick(position, true),
      onMove: (position) => position.inside && this.pick(position),
    });
  }

  /** Rebuild the model and draw now. */
  update() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const m = this.model();
    if (!m) {
      this.m = null;
      return;
    }
    const t = logOf(m.log);
    m.series = m.series.map((s) => ({ ...s, ty: s.y.map(t) }));
    m.hlines = (m.hlines ?? []).map((h) => ({ ...h, ty: t(h.y) }));
    m.marks = (m.marks ?? []).map((mark) => ({ ...mark, ty: t(mark.y) }));
    this.m = m;
    let x0 = Infinity;
    let x1 = -Infinity;
    for (const v of m.x) if (Number.isFinite(v)) (x0 = Math.min(x0, v)), (x1 = Math.max(x1, v));
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const s of m.series) for (const v of s.ty) if (v !== null) (y0 = Math.min(y0, v)), (y1 = Math.max(y1, v));
    for (const h of m.hlines) if (h.ty !== null) (y0 = Math.min(y0, h.ty)), (y1 = Math.max(y1, h.ty));
    for (const v of m.band ?? []) (y0 = Math.min(y0, v)), (y1 = Math.max(y1, v));
    this.chart.setDomain(x1 >= x0 ? padded(x0, x1, 0.03) : [0, 1], y1 >= y0 ? padded(y0, y1) : [0, 1]);
    this.chart.render();
  }

  /** Draw at the next animation frame, at most once per frame (a replay sends many updates). */
  schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.update());
  }

  color(chart, name) {
    return name === "critical" ? critical(chart.canvas) : chart.theme[name] ?? chart.theme.series1;
  }

  draw(ctx, chart) {
    const m = this.m;
    if (!m) return;
    const p = chart.plot;
    if (m.band) {
      const [low, high] = m.band.map((v) => chart.sy(v));
      ctx.fillStyle = chart.theme.wash;
      ctx.fillRect(p.x, high, p.w, low - high);
    }
    for (const h of [...m.hlines, ...(m.band ?? []).map((v) => ({ ty: v }))]) {
      if (h.ty === null) continue;
      ctx.strokeStyle = chart.theme.ink2;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p.x, chart.sy(h.ty));
      ctx.lineTo(p.x + p.w, chart.sy(h.ty));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const s of m.series) {
      ctx.strokeStyle = this.color(chart, s.color);
      ctx.lineWidth = s.width ?? 1.75;
      ctx.setLineDash(s.dash ? [5, 4] : []);
      if (!s.pointsOnly) {
        ctx.beginPath();
        let open = false;
        for (let i = 0; i < s.ty.length; i++) {
          const t = s.ty[i];
          if (t === null || !Number.isFinite(m.x[i])) {
            open = false;
            continue;
          }
          const X = chart.sx(m.x[i]);
          const Y = chart.sy(t);
          if (open) ctx.lineTo(X, Y);
          else ctx.moveTo(X, Y);
          open = true;
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (s.points || s.pointsOnly) {
        ctx.fillStyle = this.color(chart, s.color);
        for (let i = 0; i < s.ty.length; i++) {
          if (s.ty[i] === null) continue;
          ctx.beginPath();
          ctx.arc(chart.sx(m.x[i]), chart.sy(s.ty[i]), s.pointsOnly ? 3.5 : 2.5, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }
    for (const mark of m.marks) {
      const X = chart.sx(m.x[mark.index]);
      const Y = mark.ty === null ? p.y + p.h - 6 : chart.sy(mark.ty);
      ctx.beginPath();
      ctx.arc(X, Y, mark.kind === "end" ? 6 : 4.5, 0, 2 * Math.PI);
      if (mark.kind === "hollow") {
        ctx.strokeStyle = chart.theme.ink2;
        ctx.lineWidth = 1.5;
        ctx.fillStyle = chart.theme.surface;
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = critical(chart.canvas);
        ctx.fill();
      }
    }
  }

  overlay(ctx, chart) {
    const m = this.m;
    if (!m || this.selected === null || !Number.isFinite(m.x[this.selected])) return;
    const p = chart.plot;
    const X = Math.round(chart.sx(m.x[this.selected])) + 0.5;
    ctx.strokeStyle = chart.theme.ink2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(X, p.y);
    ctx.lineTo(X, p.y + p.h);
    ctx.stroke();
    const y = this.marked === null ? null : m.series[0]?.ty[this.marked];
    if (y !== null && y !== undefined && Number.isFinite(m.x[this.marked])) ring(ctx, chart, chart.sx(m.x[this.marked]), chart.sy(y));
  }

  /** The value nearest a position (among equal x, the nearest in y); a tap also marks it. */
  pick(position, tapped = false) {
    const m = this.m;
    if (!m || !m.x.length) return;
    const away = (i) => [Math.abs(m.x[i] - position.x), Math.abs((m.series[0]?.ty[i] ?? Infinity) - position.y)];
    let best = 0;
    for (let i = 1; i < m.x.length; i++) {
      const [a, b] = [away(i), away(best)];
      if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) best = i;
    }
    if (tapped && this.onMark) this.onMark(best);
    else this.select(best);
  }

  select(index) {
    this.selected = index;
    this.chart.paint();
    if (this.readout) this.readout.textContent = this.m?.describe?.(index) ?? "";
  }
}

// ------------------------------------------------------------------ CSV and code helpers

/** A text cell (an id): formula-like cells get a leading apostrophe (OWASP), then RFC 4180 quoting; as the workbench's exports. */
function csvCell(value) {
  const raw = String(value);
  const plainNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw);
  const safe = !plainNumber && /^[=+\-@\t\r']/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const infinite = (v) => (v === Infinity ? "Inf" : v === -Infinity ? "-Inf" : num(v));
const num = (v) => (v === null || v === undefined || !Number.isFinite(v) ? "" : String(v));
const flag = (v) => (v === null || v === undefined ? "" : v ? "1" : "0");
const slug = (text) => String(text ?? "").replace(/\.[a-z]+$/i, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "data";

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

const codeValue = (value) =>
  Array.isArray(value) ? `[${value.map(codeValue).join(", ")}]` : typeof value === "number" && value >= 1000 && Number.isInteger(Math.log10(value)) ? `1e${Math.log10(value)}` : JSON.stringify(value);
const callCode = ({ fn, options, ...step }) => (!fn ? JSON.stringify(step) : options ? `pw.${fn}({ ${Object.entries(options).map(([key, value]) => `${key}: ${codeValue(value)}`).join(", ")} })` : `pw.${fn}()`);
const stepsCode = (token) => `[${preprocessCalls(isPreprocessToken(token) ? token : "none", null).map(callCode).join(", ")}]`;
// Text from files in generated code: inside code always as a string literal
// (codeString, which also escapes U+2028 and U+2029), inside a comment on one
// line (oneLine): a line break in a file name or a CSV header must never
// start a line of code the user runs.
const oneLine = (text) => String(text ?? "").replace(/[\r\n\u2028\u2029\u0085\v\f]/g, " ");
const codeString = (text) => JSON.stringify(String(text)).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const names = (list) => `[${list.map(codeString).join(", ")}]`;

/** The options that a file is read with, as code: its name, and which columns are what. */
const readingOptions = (file, { response, group, ignore } = {}) =>
  `{ name: ${codeString(file)}${response === undefined ? "" : `, response: ${codeString(response)}`}${group === undefined ? "" : `, group: ${codeString(group)}`}${ignore ? `, ignore: ${names(ignore)}` : ""} }`;

/**
 * Code that reads a source into `name`, with the files it needs. `order`:
 * "none" (as read: the readers' order, as a study is read), "time" (by
 * time stamp, ties by file name and position) or "name".
 */
function sourceCode(plan, name, order = "name") {
  if (!plan) return { needs: [], lines: [`// (no data)`] };
  if (plan.example === "blend") {
    return {
      needs: [],
      lines: [
        `// The simulated blend of the recipe: the calibration beers converging on their mean spectrum.`,
        `const beerCal = (await pw.datasets.load("beer")).role("calibration");`,
        `const n = beerCal.rows, p = beerCal.cols, mean = new Float64Array(p);`,
        `for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) mean[j] += beerCal.X[i * p + j] / n;`,
        `const blendX = new Float64Array(n * p);`,
        `for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) blendX[i * p + j] = mean[j] + (beerCal.X[i * p + j] - mean[j]) * Math.exp(-i / 6);`,
        `const ${name} = new pw.Dataset({ ...beerCal, name: "simulated blend", X: blendX, y: new Float64Array(n).fill(NaN), responseName: "", responseUnit: "", ids: beerCal.ids.map((_, i) => \`S\${i + 1}\`) });`,
      ],
    };
  }
  if (plan.example === "drift" || plan.example === "band") {
    const band = plan.example === "band";
    return {
      needs: [],
      lines: [
        band
          ? `// The test beers, then the same spectra with a band (height 0.2 at 1200 nm, SD 20 nm) and no references.`
          : `// The test beers as measured, then again with references 1.5 % Plato lower (residuals +1.5 from check 21).`,
        `const beerTest = (await pw.datasets.load("beer")).role("test");`,
        `const m = beerTest.rows, q = beerTest.cols, seqX = new Float64Array(2 * m * q);`,
        `seqX.set(beerTest.X, 0);`,
        `seqX.set(beerTest.X, m * q);`,
        ...(band ? [`for (let i = m; i < 2 * m; i++) for (let j = 0; j < q; j++) seqX[i * q + j] += 0.2 * Math.exp(-0.5 * ((beerTest.axis[j] - 1200) / 20) ** 2);`] : []),
        `const seqIds = [...beerTest.ids, ...beerTest.ids.map((id) => \`\${id}${band ? "+band" : "-1.5"}\`)];`,
        `const ${name} = new pw.Dataset({ ...beerTest, name: "sequence", X: seqX, ids: seqIds, roles: seqIds.map(() => "test"), sourceRows: seqIds.map((_, i) => i),`,
        band
          ? `  y: new Float64Array(2 * m).fill(NaN), responseName: "", responseUnit: "" });`
          : `  y: Float64Array.from([...beerTest.y, ...Array.from(beerTest.y, (v) => v - 1.5)]) });`,
      ],
    };
  }
  if (plan.example === "beer-calibration") return { needs: [], lines: [`const ${name} = (await pw.datasets.load("beer")).role("calibration");`] };
  if (plan.example === "beer-test") return { needs: [], lines: [`const ${name} = (await pw.datasets.load("beer")).role("test");`] };
  if (plan.csv) {
    const file = `files[${codeString(plan.csv)}]`;
    const options = readingOptions(plan.csv, plan.csvOptions);
    if (plan.orderColumn === undefined) return { needs: [plan.csv], lines: [`const ${name} = pw.datasets.fromCSV(${file}, ${options});`] };
    return {
      needs: [plan.csv],
      lines: [
        `// In the order of a column of the file (equal values in file order); it is not a reference.`,
        `const { readOrderColumn } = await import("./csv.js");`,
        `const ${name}At = readOrderColumn(${file}, ${codeString(plan.orderColumn)}).values;`,
        `const ${name}Read = pw.datasets.fromCSV(${file}, ${options});`,
        `const ${name} = ${name}Read.take([...${name}At.keys()].sort((a, b) => ${name}At[a] - ${name}At[b] || a - b));`,
      ],
    };
  }
  const reads = [
    ...(plan.jcamp?.length ? [`pw.datasets.fromJCAMP(${names(plan.jcamp)}.map((name) => ({ name, text: files[name] })))`] : []),
    ...(plan.spc?.length ? [`pw.datasets.fromSPC(${names(plan.spc)}.map((name) => ({ name, bytes: files[name] })))`] : []),
    ...(plan.opus?.length ? [`pw.datasets.fromOPUS(${names(plan.opus)}.map((name) => ({ name, bytes: files[name] })))`] : []),
    ...(plan.mrspectra?.length ? [`pw.datasets.fromMRSpectra(${`[${plan.mrspectra.map((pair) => names(pair)).join(", ")}]`}.map(([name, json]) => ({ name, bytes: files[name], json: files[json] })))`] : []),
  ];
  const needs = [...(plan.jcamp ?? []), ...(plan.spc ?? []), ...(plan.opus ?? []), ...(plan.mrspectra ?? []).flat(), ...(plan.table ? [plan.table] : [])];
  const read = reads.length > 1 ? `pw.datasets.stack([\n  ${reads.join(",\n  ")},\n])` : reads[0];
  const raw = `${name}Read`;
  const lines = [`let ${raw} = ${read};`, ...(plan.table ? [`${raw} = pw.datasets.withReferences(${raw}, files[${codeString(plan.table)}], ${readingOptions(plan.table, plan.options)});`] : [])];
  if (order === "none") return { needs, lines: [...lines, `const ${name} = ${raw};`] };
  return {
    needs,
    lines: [
      ...lines,
      order === "time"
        ? `// In acquisition order: the time stamp each file records (read as UTC); ties by file name (numbers as numbers), then position in the file.`
        : `// In file-name order (numbers in names compared as numbers), then position in the file.`,
      `const ${name}Spectrum = (i) => ${raw}.source.spectra[${raw}.sourceRows[i]];`,
      `const ${name}ByFile = (a, b) => ${name}Spectrum(a).file.localeCompare(${name}Spectrum(b).file, undefined, { numeric: true }) || ${name}Spectrum(a).index - ${name}Spectrum(b).index;`,
      order === "time"
        ? `const ${name}Order = [...${raw}.ids.keys()].sort((a, b) => Date.parse(${name}Spectrum(a).timestamp + "Z") - Date.parse(${name}Spectrum(b).timestamp + "Z") || ${name}ByFile(a, b));`
        : `const ${name}Order = [...${raw}.ids.keys()].sort(${name}ByFile);`,
      `const ${name} = ${raw}.take(${name}Order);`,
    ],
  };
}

function needsLine(needs) {
  if (!needs.length) return [];
  return [oneLine(`// Needs ${needs.length === 1 ? needs[0] : `these ${needs.length} files`} attached: in the workbench's script cell, Attach files…${needs.length > 1 ? ` (${needs.slice(0, 6).join(", ")}${needs.length > 6 ? ", …" : ""})` : ""}.`)];
}

function setCode(id, text) {
  $(id).textContent = text;
}

function wireCopy(button, codeId) {
  $(button).addEventListener("click", async () => {
    const status = $(button).nextElementSibling;
    try {
      await navigator.clipboard.writeText($(codeId).textContent);
      status.textContent = "Copied.";
    } catch {
      status.textContent = "Copying is not allowed here; select the code and copy it.";
    }
  });
}

// ------------------------------------------------------------------ preprocessing choices

const BLEND_CHOICES = ["none", "snv", "snv>sg(15,2,1)", "sg(15,2,1)", "sg(15,2,2)", "detrend(1)>snv", "rnv(25)"];
const CAL_CHOICES = ["snv", "none", "msc", "snv>sg(15,2,1)", "msc>sg(15,2,1)", "sg(15,2,1)", "snv>sg(15,2,2)", "emsc(2)", "detrend(1)>snv"];
const BATCH_CHOICES = ["none", "snv", "msc", "snv>sg(15,2,1)"];

function fillChoices(select, tokens, chosen) {
  select.replaceChildren(
    ...tokens.filter(isPreprocessToken).map((token) => {
      const option = new Option(capital(describePreprocess(token)), token);
      option.selected = token === chosen;
      return option;
    }),
  );
}

// ------------------------------------------------------------------ file summaries

function sourceText(s, extra = "") {
  if (!s) return "";
  const axis = `${sig(s.axisFirst)}–${sig(s.axisLast)}${s.axisUnit ? ` ${s.axisUnit}` : ""}`;
  const refs = s.references ? `, ${s.references} with ${s.responseName ? `${s.responseName} ` : ""}references` : ", no references";
  const how = s.order === "time" ? "by acquisition time" : "by file name";
  const order = s.example ? "" : s.csv ? " In file order (one spectrum per row)." : ` In order ${how}: first ${listed(s.firstIds)}, last ${s.lastId}.`;
  return `${capital(s.what)}: ${plural(s.rows, "spectrum", "spectra")} of ${s.cols} points (${axis})${refs}.${order}${s.notes?.length ? ` ${s.notes.join(" ")}` : ""}${extra} They stay on this device.`;
}

function errorText(error) {
  return error.stopped ? "Stopped." : `${error.code && !/^INVALID_FILES$/.test(error.code) ? `${error.code}: ` : ""}${error.message}`;
}

// The errors on the page that quote a table's cell, which may be a reference: by element, what was said and what to say once anything is hidden.
const quoting = new Map();
/** Is anything hidden now: in the workbench, or (the Predict card's sequence) by its box? */
const anyHidden = (id) => (["seq-source", "chart-status"].includes(id) && $("seq-blind").checked) || blindStudies().hidden.length > 0;

/** Write an error into the element `id`, without the cell it quotes when anything is hidden. */
function sayError(id, error, before = "") {
  const said = `${before}${errorText(error)}`;
  if (error.unquoted) quoting.set(id, { said, instead: `${before}${errorText({ code: error.code, message: error.unquoted })}` });
  else quoting.delete(id);
  $(id).textContent = said;
  unquoteErrors();
}

/** Take the quoted cells off the page when something became hidden after they were written. */
function unquoteErrors() {
  for (const [id, { said, instead }] of quoting) {
    if ($(id).textContent !== said) quoting.delete(id); // (written over since)
    else if (anyHidden(id)) {
      $(id).textContent = instead;
      quoting.delete(id);
    }
  }
}

// An empty or unreadable field (Safari's value of "−5" without acceptMinusSign) is NaN, not 0.
const numberOf = (id) => {
  const value = $(id).value.trim();
  return value === "" || $(id).validity?.badInput ? NaN : Number(value);
};
// Every number field takes U+2212 as "-" (where only positive values are meant, the field then refuses it rather than taking a positive number).
acceptMinusSign(document);
fitNumberFields(document);

// ================================================================== 1. blend end point

const blend = { source: null, summary: null, result: null, live: null };

const blendChart = new SeriesChart($("blend-chart"), $("blend-readout"), () => {
  const r = blend.live ?? blend.result;
  if (!r) return null;
  const timed = r.timed;
  const x = r.blocks.map((b) => (timed ? b.time : b.last + 1));
  const endIndex = r.endPoint ? r.blocks.findIndex((b) => b.last === r.endPoint.scan) : -1;
  const log = $("blend-log").checked;
  return {
    x,
    xLabel: timed ? "time of the block's last scan (s)" : "last scan of the block",
    yLabel: `${log ? "log₁₀ " : ""}${r.options.relative ? "% RSD" : "SD"} (${r.options.statistic})`,
    log,
    series: [{ y: r.blocks.map((b) => b.value), color: "series1", points: r.blocks.length <= 80 }],
    hlines: r.options.threshold ? [{ y: r.options.threshold }] : [],
    marks: [
      ...r.blocks.flatMap((b, i) => (b.gap ? [{ index: i, y: null, kind: "hollow" }] : [])),
      ...(endIndex >= 0 ? [{ index: endIndex, y: r.blocks[endIndex].value, kind: "end" }] : []),
    ],
    describe: (i) => {
      const b = r.blocks[i];
      return `Block ${i + 1}: scans ${b.first + 1}–${b.last + 1} (${r.ids[b.first] ?? "?"}–${r.ids[b.last] ?? "?"})${timed ? `, ${sig(b.time)} s` : ""}: ${b.value === null ? "invalid (a gap)" : sig(b.value, 5)}${b.below === null ? "" : b.below ? ", below the threshold" : ", not below"}.`;
    },
  };
});

function blendJob(kind) {
  return {
    kind,
    source: blend.source,
    order: $("blend-order").value,
    timeSource: $("blend-time").value,
    preprocess: $("blend-pre").value,
    from: numberOf("blend-from"),
    to: numberOf("blend-to"),
    blockSize: Math.round(numberOf("blend-block")),
    statistic: $("blend-stat").value,
    relative: $("blend-relative").checked && !$("blend-relative").disabled,
    threshold: numberOf("blend-threshold"),
    consecutive: Math.round(numberOf("blend-consecutive")),
    maxGap: $("blend-time").value === "none" ? NaN : numberOf("blend-gap"), // the gap rule needs times
    pace: Number($("blend-pace").value),
  };
}

const TIME_UNIT_WORDS = { "": "seconds (no unit in its header)", s: "seconds", sec: "seconds", secs: "seconds", second: "seconds", seconds: "seconds", ms: "milliseconds", min: "minutes", mins: "minutes", minute: "minutes", minutes: "minutes", h: "hours", hr: "hours", hrs: "hours", hour: "hours", hours: "hours" };
const TIME_SCALE = { seconds: 1, milliseconds: 0.001, minutes: 60, hours: 3600 };
const timeUnitOf = (s) => TIME_UNIT_WORDS[(s?.responseUnit ?? "").trim().toLowerCase()] ?? null;

function blendOptionsShown(s) {
  const instrument = Boolean(s && !s.csv && !s.example);
  $("blend-order").disabled = !instrument;
  $("blend-order").querySelector('option[value="time"]').disabled = instrument && !s.timed;
  if (s?.order === "time" || s?.order === "name") $("blend-order").value = s.order;
  const time = $("blend-time");
  const unit = timeUnitOf(s);
  time.querySelector('option[value="files"]').disabled = !(instrument && s.timed);
  time.querySelector('option[value="column"]').disabled = !(s?.csv && s.responseName && unit);
  time.querySelector('option[value="column"]').textContent = s?.csv && s.responseName ? `the CSV's ${s.responseName} column${unit ? ` (${unit.replace(/ \(.*/, "")})` : ""}` : "the CSV's value column";
  if (time.selectedOptions[0]?.disabled) time.value = "none";
  $("blend-gap").disabled = time.value === "none";
  $("blend-time-note").textContent =
    s?.csv && s.responseName
      ? unit
        ? `The ${s.responseName} column can give the times: read as ${unit}, converted to seconds.`
        : `The ${s.responseName} column is in "${s.responseUnit}", not a unit of time (s, ms, min, h), so it cannot give the times.`
      : "";
  $("blend-order-note").textContent = !s
    ? ""
    : s.example
      ? "The example's scans are in the order the recipe builds them."
      : s.csv
        ? "A CSV file's rows are its scans in acquisition order."
        : s.timed
          ? "Every spectrum carries the acquisition time its file records: order by it (ties by file name, then position in the file), or by file name (numbers in names compared as numbers)."
          : "These files record no acquisition time for every spectrum: they are ordered by file name (numbers in names compared as numbers), then by position in the file.";
}

function relativeShown() {
  const pre = $("blend-pre").value !== "none";
  $("blend-relative").disabled = pre;
  if (pre) $("blend-relative").checked = false;
}

async function openBlend(source) {
  blend.source = source;
  $("blend-source").textContent = waitingText(runners.blend, "Reading…");
  try {
    const out = await runners.blend.run({ kind: "open", source, order: $("blend-order").value });
    if (blend.source !== source) return; // a newer file was picked meanwhile
    blend.summary = out.summary;
    $("blend-source").textContent = sourceText(out.summary);
    $("blend-from").value = out.summary.axisMin;
    $("blend-to").value = out.summary.axisMax;
    blendOptionsShown(out.summary);
    if (source.example === "blend") $("blend-block").value = "5";
    blendCode();
  } catch (error) {
    if (blend.source !== source) return;
    blend.source = null;
    blend.summary = null;
    sayError("blend-source", error, "Not opened: ");
  }
}

runners.blend.onChange((runner) => {
  $("blend-stop").disabled = !runner.busy;
  $("blend-run").disabled = runner.busy;
  $("blend-replay").disabled = runner.busy;
});

async function runBlend(kind) {
  if (!blend.source) {
    $("blend-status").textContent = "Open scans first (or use the example).";
    return;
  }
  const job = blendJob(kind);
  blend.live = null;
  $("blend-progress").textContent = "";
  $("blend-status").textContent = waitingText(runners.blend, kind === "replay" ? "Replaying: scans go one at a time through movingBlockStream…" : "Computing in the worker…");
  const live = {
    kind: "live",
    blocks: [],
    endPoint: null,
    ids: [],
    timed: job.timeSource !== "none",
    options: { blockSize: job.blockSize, statistic: job.statistic, relative: job.relative, threshold: job.threshold > 0 ? job.threshold : undefined },
  };
  let shownAt = 0;
  blend.hiddenWhy = null;
  try {
    const out = await runners.blend.run(job, (progress) => {
      if (!live.timeStudies) {
        // The first word of whose references the times may be: made blind since the job was sent, the replay ends unseen.
        live.timeStudies = progress.timeStudies;
        blend.live = live;
        applyBlindToBlend();
        if (blend.live !== live) return;
      }
      live.ids[progress.scan] = progress.id;
      if (progress.block) {
        live.blocks.push(progress.block);
        if (progress.block.endPoint && !live.endPoint) live.endPoint = { scan: progress.block.last };
      }
      $("blend-result").hidden = false;
      blendChart.schedule();
      // The count goes to a line that is not announced; at most a few times a second.
      const now = performance.now();
      if (now - shownAt > 200 || progress.scan + 1 === progress.rows) {
        shownAt = now;
        $("blend-progress").textContent = `Replay: scan ${progress.scan + 1} of ${progress.rows}${live.endPoint ? `; end point reached at scan ${live.endPoint.scan + 1}` : ""}.`;
      }
    });
    blend.live = null;
    if (timesHidden(out)) { // made blind while it was computed: dropped unseen
      clearBlend();
      $("blend-status").textContent = BLEND_HIDDEN;
      return;
    }
    blend.result = out;
    $("blend-progress").textContent = "";
    showBlend(out);
    $("blend-status").textContent = `Done in a worker${out.kind === "replay" ? " (replay)" : ""}.`;
  } catch (error) {
    blend.live = null;
    if (error.code === "BLIND") clearBlend(); // (an earlier result may hold what is hidden now)
    if (blend.hiddenWhy) $("blend-status").textContent = blend.hiddenWhy;
    else sayError("blend-status", error);
    if (blend.result) blendChart.update();
  }
}

const BLEND_HIDDEN = "The times of this blend come from a value column that may hold references the workbench hides now (blind), so its result is not shown.";
/** Were the times of a blend read from a value column that may hold references hidden now? */
const timesHidden = (r) => Boolean(r?.timeStudies?.length) && r.timeStudies.some((key) => blindStudies().hidden.includes(key));

/** Nothing of an earlier blend stays, on the page or in memory. */
function clearBlend() {
  blend.result = null;
  blend.live = null;
  for (const id of ["blend-text", "blend-table", "blend-progress", "blend-readout"]) $(id).replaceChildren();
  blendChart.selected = null;
  blendChart.update();
  blendChart.chart.render();
  $("blend-result").hidden = true;
}

/** Hide a blend, shown or being replayed, whose times blind mode now hides. */
function applyBlindToBlend() {
  if (!timesHidden(blend.result) && !timesHidden(blend.live)) return;
  const replaying = Boolean(blend.live);
  clearBlend();
  $("blend-status").textContent = BLEND_HIDDEN;
  if (replaying) {
    blend.hiddenWhy = BLEND_HIDDEN;
    runners.blend.stop();
  }
}

function showBlend(r) {
  $("blend-result").hidden = false;
  const o = r.options;
  const blocks = r.blocks;
  const below = blocks.filter((b) => b.below).length;
  const gaps = blocks.filter((b) => b.gap).length;
  const end = r.kind === "replay" ? r.batch.endPoint : r.endPoint;
  const unit = o.relative ? " % RSD" : "";
  const parts = [
    `${plural(blocks.length, "block")} of ${o.blockSize} scans (${r.preprocessText}; ${r.cols} variables, ${sig(r.axis[0])}–${sig(r.axis[1])}${r.order === "time" ? "; by acquisition time" : r.order === "name" ? "; by file name" : ""}${r.timeScale && r.timeScale !== 1 ? `; times converted to seconds (× ${r.timeScale})` : ""}), each the ${{ mean: "mean", pooled: "pooled (root mean variance)", max: "largest" }[o.statistic]} of the variables' ${o.relative ? "% RSDs" : "SDs"}. `,
  ];
  if (o.threshold) {
    parts.push(`${below} below the threshold ${sig(o.threshold)}${unit}${gaps ? `; ${gaps} invalid (scans more than ${o.maxGap} s apart)` : ""}. `);
    if (end) {
      parts.push(
        strong(`End point: scan ${end.scan + 1}`),
        ` (${end.id ?? r.ids[end.scan]}${r.timed && Number.isFinite(end.time) ? `, ${sig(end.time)} s` : ""}): the last scan of block ${end.block + 1} (scans ${end.scan - o.blockSize + 2}–${end.scan + 1}), the ${ordinal(o.consecutive)} consecutive block strictly below ${sig(o.threshold)}${unit}.`,
      );
    } else parts.push(strong("No end point"), `: no run of ${o.consecutive} consecutive blocks below ${sig(o.threshold)}${unit}.`);
  } else parts.push("No threshold, so no end point.");
  if (r.kind === "replay") {
    const a = r.agreement;
    const ok = a.sameBlocks && a.sameEndPoint;
    parts.push(
      " Replay through movingBlockStream, one scan at a time (each preprocessed on its own): ",
      ok ? "the same" : strong("NOT the same"),
      ` ${plural(blocks.length, "block")} and end point as movingBlockSD on the whole run (largest difference ${a.maxDifference === 0 ? "0" : sig(a.maxDifference)}; stream end point ${r.endPoint ? `scan ${r.endPoint.scan + 1}` : "none"}).`,
    );
  }
  say($("blend-text"), parts);
  fillTable(
    $("blend-table"),
    ["Block", "Scans", "Ids", ...(r.timed ? ["Time (s)"] : []), "Value", "Below", "Gap"],
    blocks.map((b, k) => [String(k + 1), `${b.first + 1}–${b.last + 1}`, `${r.ids[b.first]}–${r.ids[b.last]}`, ...(r.timed ? [sig(b.time)] : []), b.value === null ? "–" : sig(b.value, 5), b.below === null ? "–" : b.below ? "yes" : "no", b.gap ? "yes" : ""]),
    (k) => Boolean(end) && blocks[k].last === end.scan,
  );
  blendChart.update();
  blendCode();
}

function blendCsv() {
  const r = blend.result;
  const end = r.kind === "replay" ? r.batch.endPoint : r.endPoint;
  const lines = [["block", "first_scan", "last_scan", "first_id", "last_id", "time_s", "value", "below_threshold", "invalid_gap", "end_point"].join(",")];
  r.blocks.forEach((b, k) => {
    lines.push([k + 1, b.first + 1, b.last + 1, csvCell(r.ids[b.first]), csvCell(r.ids[b.last]), r.timed ? num(b.time) : "", num(b.value), flag(b.below), flag(b.gap), end && b.last === end.scan ? "1" : "0"].join(","));
  });
  return lines.join("\n") + "\n";
}

function blendCode() {
  if (!blend.summary) {
    setCode("blend-code", "// Open scans (or use the example) to see the code.");
    return;
  }
  const job = blendJob("blend");
  const s = blend.summary;
  const order = s.csv || s.example ? "none" : job.order === "time" && s.timed ? "time" : "name";
  const { needs, lines } = sourceCode(s.plan, "scans", order);
  const steps = stepsCode(job.preprocess);
  const pre = job.preprocess !== "none";
  const timed = job.timeSource !== "none";
  const gap = timed && job.maxGap > 0;
  const scale = TIME_SCALE[timeUnitOf(s)?.replace(/ \(.*/, "")] ?? 1;
  const options = [
    `blockSize: ${job.blockSize}`,
    `statistic: ${JSON.stringify(job.statistic)}`,
    `relative: ${job.relative}`,
    ...(job.threshold > 0 ? [`threshold: ${job.threshold}`] : []),
    `consecutive: ${job.consecutive}`,
  ];
  setCode(
    "blend-code",
    [
      `// Blend end point: moving-block SD, as the Monitoring view computes it.`,
      ...needsLine(needs),
      `const pw = await import("./patworks.js");`,
      `await pw.load();`,
      ...lines,
      `const raw = scans.window(${job.from}, ${job.to});`,
      pre ? `const steps = ${steps}; // row-wise: each scan alone gives the same numbers` : `// No preprocessing.`,
      pre ? `const prepared = pw.preprocess(raw, steps);` : `const prepared = raw;`,
      ...(timed
        ? [
            job.timeSource === "column"
              ? `const time = Array.from(raw.y${scale === 1 ? "" : `, (t) => t * ${scale}`}); // the CSV's ${oneLine(s.responseName)} column, in seconds`
              : `const stamps = raw.ids.map((_, i) => Date.parse(raw.source.spectra[raw.sourceRows[i]].timestamp + "Z"));\nconst time = stamps.map((t) => (t - stamps[0]) / 1000); // seconds from the first scan`,
          ]
        : []),
      `const options = { ${options.join(", ")} };`,
      `const run = await pw.movingBlockSD(prepared, { ...options${timed ? `, time${gap ? `, maxGap: ${job.maxGap}` : ""}` : ""} });`,
      `print(run.endPoint ? \`end point: scan \${run.endPoint.scan + 1} (\${run.endPoint.id}), block \${run.endPoint.block + 1}\` : "no end point");`,
      `// The same rule live: one scan at a time through the stream.`,
      `const live = pw.movingBlockStream(${gap ? `{ ...options, maxGap: ${job.maxGap} }` : "options"});`,
      `for (let i = 0; i < raw.rows; i++) live.push(${pre ? "pw.preprocess(raw.take([i]), steps).X" : "raw.X.subarray(i * raw.cols, (i + 1) * raw.cols)"}${timed ? ", time[i]" : ""});`,
      `print(\`stream end point: \${live.endPoint === null ? "none" : \`scan \${live.endPoint + 1}\`}\`);`,
      `live.dispose();`,
      `plot.line({ x: run.blocks.map((b) => b.last + 1), ys: [run.blocks.map((b) => b.value)], names: ["block SD"], xLabel: "last scan of the block", yLabel: "SD", title: "Moving-block SD" });`,
    ].join("\n"),
  );
}

$("blend-files").addEventListener("change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  if (files.length) openBlend({ files });
});
$("blend-example").addEventListener("click", () => openBlend({ example: "blend" }));
$("blend-run").addEventListener("click", () => runBlend("blend"));
$("blend-replay").addEventListener("click", () => runBlend("replay"));
$("blend-stop").addEventListener("click", () => runners.blend.stop());
$("blend-log").addEventListener("change", () => blendChart.update());
$("blend-time").addEventListener("change", () => {
  $("blend-gap").disabled = $("blend-time").value === "none";
  blendCode();
});
$("blend-pre").addEventListener("change", relativeShown);
for (const id of ["blend-order", "blend-pre", "blend-from", "blend-to", "blend-block", "blend-stat", "blend-relative", "blend-threshold", "blend-consecutive", "blend-gap"]) $(id).addEventListener("change", blendCode);
$("blend-download").addEventListener("click", () => {
  const r = blend.result;
  if (!r) return;
  download(`patworks-blend-${slug(r.summary.what)}-b${r.options.blockSize}-${r.options.statistic}${r.options.relative ? "-rsd" : ""}-${slug(r.preprocess)}.csv`, blendCsv());
});
wireCopy("blend-copy", "blend-code");

// ================================================================== 2. prediction control chart

const chartState = { marked: null, columns: [], orderColumn: undefined, referenceColumn: undefined, sequence: null, seqSummary: null, analysis: null, calFiles: null, calSummary: null, calibration: null, result: null };

function calibrationSpec() {
  const sourceKind = $("cal-source").value;
  const lv = $("cal-lv").value;
  return {
    source: sourceKind,
    files: sourceKind === "beer" ? null : chartState.calFiles,
    analysis: sourceKind === "analysis" ? chartState.analysis : null,
    preprocess: $("cal-pre").value,
    model: $("cal-model").value,
    from: numberOf("cal-from"),
    to: numberOf("cal-to"),
    lv: lv === "auto" ? "auto" : Number(lv),
    cvMethod: $("cal-cv").value,
    folds: Math.round(numberOf("cal-folds")),
  };
}

function calSourceShown() {
  const kind = $("cal-source").value;
  $("cal-analysis-group").hidden = kind !== "analysis";
  $("cal-files-group").hidden = kind === "beer";
  $("cal-files-label").textContent = kind === "analysis" ? "Its spectra…" : "Open spectra…";
  $("cal-settings").hidden = kind === "analysis";
  const files = chartState.calFiles?.length ? `${listed(chartState.calFiles.map((f) => f.name).slice(0, 4))}${chartState.calFiles.length > 4 ? ", …" : ""}` : "";
  const parts = [];
  if (kind === "analysis") {
    parts.push(chartState.analysis ? `Analysis: ${chartState.analysis.name}.` : "Pick a file from Save analysis in the workbench.");
    parts.push(files ? `Spectra: ${files}.` : "An analysis of beer needs nothing else; for other spectra pick the same files it was made from.");
  } else if (kind === "spectra") {
    parts.push(files ? `Spectra: ${files}.` : "Pick one CSV with a reference column, or instrument files with one reference table. Calibration rows only (a role column may mark test rows, which are left out).");
  }
  $("cal-source-status").textContent = parts.join(" ");
}

function modelWords(c) {
  const s = c.settings;
  const comp = s.model === "pcr" ? plural(s.lv, "principal component") : plural(s.lv, "latent variable");
  return `${s.model === "pcr" ? "PCR" : "PLS"}, ${comp}${s.auto ? " (lowest RMSECV)" : ""}, ${c.preprocessText}, ${sig(c.axis[0])}–${sig(c.axis[1])}${c.axisUnit ? ` ${c.axisUnit}` : ""}${s.excludedRanges?.length ? `, without ${s.excludedRanges.length} variable range${s.excludedRanges.length > 1 ? "s" : ""}` : ""}`;
}

/** Whether a calibration from a saved analysis reproduces it: true, false, or null (no analysis). */
const reproduces = (c) => (c?.reproduction ? c.reproduction.reproduces : null);

function calibrationParts(c) {
  const unit = c.responseUnit ? ` ${c.responseUnit}` : "";
  const cv = { venetian: "venetian blinds", contiguous: "contiguous blocks", kfold: "shuffled k-fold", loo: "leave-one-out" }[c.settings.cvMethod];
  const fit = c.residualSource === "fit";
  // A saved analysis with batches: its folds, and that the numbers here count every row alike whatever its unit.
  const batches = c.settings.batches;
  const design = batches?.whole
    ? `${{ venetian: "every k-th batch", contiguous: "neighbouring batches", kfold: "shuffled batches", loo: "one batch at a time" }[c.settings.cvMethod]}, ${c.numFolds} folds, as saved; every row equal`
    : `${cv}${c.settings.cvMethod === "loo" ? "" : `, ${c.numFolds} folds`}${batches?.divided ? ", batches split across folds" : ""}${batches ? "; every row equal" : ""}`;
  const parts = [
    strong(capital(modelWords(c))),
    ` on ${c.rows} calibration rows of ${c.studyName ?? "the study"}${c.settings.excluded?.length ? ` (${c.settings.excluded.length} excluded as in the analysis)` : ""}. `,
    fit
      ? `No cross-validation: RMSEC ${fixed(c.rmsec, 4)}${unit}; SD of the fit residuals ${fixed(c.residualSd, 4)}${unit}: the charts' reference, narrower than cross-validated residuals, so the charts alarm sooner. `
      : `RMSECV ${fixed(c.rmsecv, 4)}${unit} (${design}); SD of the cross-validated residuals ${fixed(c.residualSd, 4)}${unit}${batches ? ", every row equal" : ""}: the charts' reference. `,
  ];
  if (c.ignoredExclusions?.length) {
    const ids = c.ignoredExclusions;
    parts.push(`Ignored: excluded ${ids.length > 1 ? "ids" : "id"} not among the calibration rows (${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}). `);
  }
  if (c.columns) {
    const { response, group } = c.columns;
    parts.push(`Its columns as in the analysis: "${response}" holds the reference values${group === null ? "" : `, "${group}" the batches`}. `);
  }
  if (c.gaps) parts.push(`As in the analysis: ${c.gaps.words.charAt(0).toLowerCase()}${c.gaps.words.slice(1)} `);
  const r = c.reproduction;
  if (r) {
    if (r.reproduces) parts.push(`Reproduces ${c.analysisName}: every saved cross-validated prediction agrees (largest difference ${r.maxDifference === 0 ? "0" : r.maxDifference.toExponential(1)}). `);
    else if (r.comparable) parts.push(strong(`Differs from ${c.analysisName}`, r.corrected ? "" : "alarm"), `: the saved cross-validated predictions differ by up to ${sig(r.maxDifference)}${r.reason ? `. ${r.reason} ` : " (another build, or settings this view cannot represent). "}`);
    else parts.push(strong(`Not compared with ${c.analysisName}`, "alarm"), `: ${r.why}. `);
  }
  if (c.noChart) parts.push(`${c.noChart} `);
  if (c.warnings?.length) parts.push(c.warnings.join(" "));
  return parts;
}

runners.chart.onChange((runner) => {
  $("chart-stop").disabled = !runner.busy;
  $("chart-run").disabled = runner.busy;
  $("cal-fit").disabled = runner.busy;
});

async function fitCalibration() {
  $("cal-text").textContent = waitingText(runners.chart, "Fitting in the worker…");
  const spec = calibrationSpec();
  chartState.pendingSpec = spec;
  try {
    const out = await runners.chart.run({ kind: "calibration", calibration: spec });
    if (chartState.pendingSpec !== spec) return null;
    if (calibrationHidden(out.calibration)) { // made blind while it was fitted: dropped unseen
      chartState.calibration = null;
      $("cal-text").textContent = CALIBRATION_HIDDEN;
      chartCode();
      return null;
    }
    chartState.calibration = out.calibration;
    say($("cal-text"), calibrationParts(out.calibration));
    chartCode();
    return out.calibration;
  } catch (error) {
    if (chartState.pendingSpec !== spec) return null;
    chartState.calibration = null;
    if (error.code === "BLIND") clearChart(); // (an earlier result may hold what is hidden now)
    sayError("cal-text", error, "Not fitted: ");
    return null;
  }
}

/** Spectra with references opened as a calibration: their axis sets the window (all of it), then the fit. */
async function openCalibrationSpectra() {
  const files = chartState.calFiles;
  $("cal-text").textContent = "Reading…";
  try {
    const out = await runners.chart.run({ kind: "open", source: { files } });
    if (chartState.calFiles !== files) return;
    chartState.calSummary = out.summary;
    $("cal-from").value = out.summary.axisMin;
    $("cal-to").value = out.summary.axisMax;
  } catch (error) {
    if (chartState.calFiles !== files) return;
    // (The columns of a file are chosen in the workbench only: its saved analysis then says what they are.)
    if (/^AMBIGUOUS_(RESPONSE|GROUP)$/.test(error.code)) error.message = `${chartState.calFiles.map((f) => f.name).slice(0, 3).join(", ")}: several columns could be the reference values or the batches. Open it in the workbench, say there what the columns are, press Save analysis, and use that file here (From: a saved analysis).`;
    sayError("cal-text", error, "Not opened: ");
    return;
  }
  await fitCalibration();
}

/**
 * The columns of a CSV sequence in the two selects, Order column and
 * Reference column: `order` and `reference` are the ones used (null: none;
 * undefined: not settled, the file was not opened, so there is a choice to make).
 */
function showColumns(columns, order, reference) {
  chartState.columns = columns ?? [];
  const fill = (select, none, used, choosable) => {
    const options = chartState.columns.flatMap((c, k) => (choosable(c) ? [new Option(c.header, String(k), c.header === used, c.header === used)] : []));
    $(`${select}-field`).hidden = !options.length;
    const ask = new Option("choose…", "ask", true, true);
    ask.disabled = true;
    const all = document.createDocumentFragment(); // (one after the other: a wide table has too many columns for the arguments of a call)
    for (const option of [...(used === undefined ? [ask] : []), new Option(none, ""), ...options]) all.append(option);
    $(select).replaceChildren(all);
    if (used === null) $(select).value = "";
  };
  fill("seq-column", "none: file order", order, (c) => c.use === "other");
  // Text is no reference; a class column only when it holds numbers (as the reader takes it).
  fill("seq-reference", "none", reference, (c) => (c.use === "other" && c.values !== "text") || (c.use === "class" && c.values === "number"));
}

/**
 * Open a sequence. `orderColumn` and `referenceColumn` are what was asked of
 * a CSV's columns: a header, null (none), or undefined (a new file: the
 * worker looks for them).
 */
async function openSequence(source, { orderColumn, referenceColumn } = {}) {
  const asked = { orderColumn, referenceColumn };
  chartState.sequence = source;
  Object.assign(chartState, asked, { seqAsked: asked });
  $("seq-source").textContent = waitingText(runners.chart, "Reading…");
  try {
    const out = await runners.chart.run({ kind: "open", sequence: true, source, order: $("seq-order").value, ...asked, blind: $("seq-blind").checked });
    if (chartState.seqAsked !== asked) return;
    chartState.seqSummary = out.summary;
    const s = out.summary;
    $("seq-order").disabled = s.csv || Boolean(s.example);
    $("seq-order").querySelector('option[value="time"]').disabled = !s.timed;
    if (s.order === "time" || s.order === "name") $("seq-order").value = s.order;
    showColumns(s.columns, s.orderColumn?.header ?? null, s.referenceColumn);
    blindShown();
  } catch (error) {
    if (chartState.seqAsked !== asked) return;
    chartState.seqSummary = null;
    // A file refused for one of its columns can still be opened with another one.
    if (error.columns) showColumns(error.columns, error.order, undefined);
    else if (orderColumn === undefined && referenceColumn === undefined) {
      chartState.sequence = null;
      showColumns(null);
    }
    sayError("seq-source", error, "Not opened: ");
    chartCode();
  }
}

/**
 * Are the sequence's references hidden by the workbench: is its own file one
 * whose test set is blind, or did the worker recognise its spectra as such a
 * study's in its last chart, whether that study was blind then or became so
 * since (in another tab)? (Until a chart, a copy is not recognised.) A
 * study blind only in the calibration's saved analysis hides them for as
 * long as that chart is shown.
 */
function sequenceHidden() {
  const { hidden } = blindStudies();
  if (chartState.seqSummary?.studyKey && hidden.includes(chartState.seqSummary.studyKey)) return true;
  const known = chartState.recognised;
  if (!known || known.sequence !== chartState.sequence) return false;
  return known.studies.some((key) => hidden.includes(key)) || known.bySaved;
}

/** The sequence's line, the blind box and the code, for the blind states now. */
function blindShown() {
  const s = chartState.seqSummary;
  const forced = sequenceHidden();
  $("seq-blind").disabled = forced;
  $("seq-blind-note").textContent = forced ? "Its test set is blind in the workbench: the references stay hidden here too." : "";
  if (s) {
    const refs = !s.references
      ? " No references: T², Q and the calibration range check the predictions; EWMA and CUSUM only with your set point and process SD."
      : forced || $("seq-blind").checked
        ? " Blind: the references are hidden, and nothing is computed from them."
        : " Residuals (prediction − reference) are charted.";
    const order = s.orderColumn ? ` In the order of the column ${s.orderColumn.header}.` : "";
    const gaps = s.gaps ? " Some spectra have points without a value (gaps): a model whose calibration had its gaps filled takes them." : "";
    $("seq-source").textContent = sourceText(s, `${order}${refs}${gaps}`).replace(s.orderColumn ? / In file order \(one spectrum per row\)\./ : /$^/, "");
  }
  chartCode();
}

/**
 * Does a result hold references that are hidden now (by the box, or in the
 * workbench)? They are its references, or the column it is ordered by when
 * that is not named as an order: the values of any other could be them.
 */
function chartHidden(r) {
  if (!r?.withReferences && !(r?.sequence.orderColumn && !r.sequence.orderColumn.ordering)) return false;
  const { hidden } = blindStudies();
  return $("seq-blind").checked || r.studies.some((key) => hidden.includes(key));
}

/** Is a calibration fitted to references that are hidden now: its study's blind split, or beer's blind rows opened from another file? */
function calibrationHidden(c) {
  if (!c) return false;
  const { hidden, splits } = blindStudies();
  return splits.includes(c.studyKey) || (splits.includes("beer") ? c.beerRows.any : hidden.includes("beer") && c.beerRows.test);
}
const CALIBRATION_HIDDEN = "Some rows of this calibration are in a test set the workbench keeps blind now, so nothing fitted to their references is shown. Lock the model there first.";

/** Hide what blind mode now hides, of what is on the page; what is still being computed is asked again when it arrives. */
function applyBlind() {
  if (calibrationHidden(chartState.calibration)) {
    chartState.calibration = null;
    $("cal-text").textContent = CALIBRATION_HIDDEN;
  }
  const calibrationOver = calibrationHidden(chartState.result?.calibration);
  if (calibrationOver || chartHidden(chartState.result)) {
    clearChart();
    $("chart-status").textContent = calibrationOver ? CALIBRATION_HIDDEN : "The references are hidden now (blind), with the charts that hold them. Chart the sequence again to see the predictions.";
  }
  applyBlindToBlend();
  unquoteErrors();
  blindShown();
}

/** Nothing of an earlier chart stays, on the page or in memory. */
function clearChart() {
  chartState.result = null;
  chartState.marked = null;
  if (chartState.recognised) chartState.recognised.bySaved = false; // (which spectra these are stays known, see sequenceHidden)
  for (const id of ["chart-text", "chart-limits", "chart-table", "chart-nochart", "chart-readout", "predict-checks", "predict-accuracy", "predict-mark", "predict-table"]) $(id).replaceChildren();
  for (const chart of chartCharts) {
    chart.selected = null;
    chart.marked = null;
    chart.update();
    chart.chart.render();
  }
  influenceChart.update();
  $("chart-result").hidden = true; // (last: a hidden canvas is not redrawn)
}

function chartJob() {
  return {
    kind: "chart",
    calibration: calibrationSpec(),
    sequence: chartState.sequence,
    order: $("seq-order").value,
    orderColumn: chartState.orderColumn,
    referenceColumn: chartState.referenceColumn,
    blind: $("seq-blind").checked,
    flagChart: $("chart-flag").value,
    lambda: numberOf("chart-lambda"),
    limitMultiplier: numberOf("chart-limit"),
    allowance: numberOf("chart-k"),
    decisionInterval: numberOf("chart-h"),
    confidence: Number($("chart-confidence").value),
    setPoint: numberOf("chart-setpoint"),
    processSd: numberOf("chart-sd"),
  };
}

async function runChart() {
  if (!chartState.sequence) {
    $("chart-status").textContent = "Open a sequence first (or use an example).";
    return;
  }
  $("chart-status").textContent = waitingText(runners.chart, "Computing in the worker…");
  const job = chartJob();
  try {
    chartState.lastJob = job;
    const out = await runners.chart.run(job);
    // Made blind (here or in the workbench) while it was computed: dropped unseen, with any earlier result.
    const { hidden } = blindStudies();
    // Which studies' spectra these are is known from now on, also when none of them is blind yet (see sequenceHidden).
    chartState.recognised = { sequence: job.sequence, studies: out.studies, bySaved: out.hiddenBy === "workbench" && !out.studies.some((key) => hidden.includes(key)) };
    if (calibrationHidden(out.calibration) || chartHidden(out)) {
      clearChart();
      applyBlind();
      $("chart-status").textContent = calibrationHidden(out.calibration) ? CALIBRATION_HIDDEN : "The references were hidden (blind) while the charts were computed: chart the sequence again.";
      return;
    }
    chartState.result = out;
    chartState.marked = null;
    chartState.calibration = out.calibration;
    say($("cal-text"), calibrationParts(out.calibration));
    showChart(out);
    if (job.sequence === chartState.sequence) blindShown();
    $("chart-status").textContent = `Done in a worker.${out.mode === "none" ? ` ${noChartWhy(job, out)}` : ""}`;
  } catch (error) {
    if (error.code === "BLIND") { // (an earlier result may hold what is hidden now)
      clearChart();
      applyBlind();
    }
    sayError("chart-status", error);
  }
}

const firstIndex = (flags) => flags.findIndex(Boolean);

/** Why a sequence without references got no EWMA or CUSUM, from what was given. */
function noChartWhy(job, r = chartState.result) {
  const point = Number.isFinite(job.setPoint);
  const sd = job.processSd > 0;
  if (point && !sd) return `No EWMA or CUSUM: a set point was given but ${Number.isFinite(job.processSd) ? "a process SD of 0 or less is" : "no process SD is"} not a scale; give the process SD (above 0) too.`;
  if (!point && sd) return "No EWMA or CUSUM: a process SD was given but no set point; give the set point too.";
  if (r?.blind) return "No EWMA or CUSUM: the references are hidden (blind); give your set point and process SD to chart the predictions.";
  return "No EWMA or CUSUM: the sequence has no references; give your set point and process SD to chart the predictions.";
}

/** What was filled in the new spectra, before the model saw them or by its first step. */
function gapsSaid({ gaps, ids, calibration }) {
  const unit = calibration.axisUnit ? ` ${calibration.axisUnit}` : "";
  const at = ([from, to]) => `${sig(from, 6)}${from === to ? "" : ` to ${sig(to, 6)}`}${unit}`;
  const { count, spectra, longest, nowhere } = gaps;
  return [
    `${plural(count, "point")} without a value (gaps) in ${spectra} of the ${plural(ids.length, "new spectrum", "new spectra")} ${count === 1 ? "is" : "are"} filled ${gaps.by === "model" ? "by the first step of the model, with what it learned from the calibration" : "with a straight line between the neighbouring values of the same spectrum, as in the calibration"}`,
    longest.points > 1 ? `; the longest gap is ${plural(longest.points, "point")} (${at([longest.from, longest.to])})` : "",
    ". ",
    gaps.by === "line" && longest.points > 10 ? "A straight line may hide a peak there. " : "",
    nowhere.length ? `No new spectrum has a value at ${listed(nowhere.slice(0, 5).map(at))}${nowhere.length > 5 ? ", …" : ""}: the model gets filled values only there. ` : "",
  ].join("");
}
/** The same of one row, or "". */
const rowGaps = (r, i) => (r.gaps?.rows[i] ? `${plural(r.gaps.rows[i], "gap")} filled` : "");

function chartSummaryParts(r) {
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const { t2, q } = r.checks.flags;
  const at = (i) => (i < 0 ? "none" : `check ${i + 1} (${r.ids[i]})`);
  const count = (flags) => flags.filter(Boolean).length;
  const parts = [`${plural(r.ids.length, "check")}. `];
  if (r.blind) parts.push(strong("Blind"), `: the references are hidden${r.hiddenBy === "workbench" ? " (the test set these spectra belong to is blind in the workbench)" : ""}, and nothing here is computed from them. `);
  if (r.gaps) parts.push(gapsSaid(r));
  if (r.mode === "residual") parts.push("Charted: the residuals (prediction − reference). ");
  else if (r.mode === "process") parts.push(`Charted: (prediction − your set point ${sig(r.setPoint)}${unit}) / your process SD ${sig(r.processSd)}${unit}. `);
  if (c) {
    const ewma = firstIndex(c.ewmaAlarm);
    const cusum = firstIndex(c.cusumAlarm);
    parts.push("First EWMA alarm: ", strong(at(ewma), "alarm"), ` (${count(c.ewmaAlarm)} checks beyond the limits). First CUSUM alarm: `, strong(at(cusum), "alarm"), ` (${count(c.cusumAlarm)}). `);
  }
  const has = r.diagnostics.limits;
  const beyond = [["T²", has.t2, t2], ["Q", has.q, q]].filter(([, limit]) => Number.isFinite(limit)).map(([name, , flags]) => `${name} beyond its limit: ${count(flags)} (first ${at(firstIndex(flags))})`);
  if (beyond.length) parts.push(`${beyond.join("; ")}. `);
  for (const why of undefinedLimits(has, { rows: r.calibration.rows, components: r.calibration.settings.lv })) parts.push(`${why} `);
  if (r.stream) parts.push(`The streaming chart, one check at a time, gives ${r.stream.same ? "the same" : "NOT the same"} values and alarms (largest difference ${r.stream.maxDifference === 0 ? "0" : sig(r.stream.maxDifference)}). `);
  if (reproduces(r.calibration) === false) parts.push(strong(`The calibration does not reproduce ${r.calibration.analysisName}`, r.calibration.reproduction.corrected ? "" : "alarm"), " (see above): these charts are of the refitted model.");
  return parts;
}

function showChart(r) {
  $("chart-result").hidden = false;
  say($("chart-text"), chartSummaryParts(r));
  showPredictions(r);
  const fit = r.calibration.residualSource === "fit";
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const conf = `${Math.round(r.diagnostics.confidence * 100)} %`;
  const L = r.diagnostics.limits;
  const items = [];
  if (r.mode === "residual") {
    items.push([
      strong("EWMA and CUSUM"),
      `: reference distribution = the ${r.calibration.rows} ${fit ? "fit" : "cross-validated"} residuals of the calibration rows (target 0, SD ${sig(c.referenceScale, 5)}${unit})${fit ? "; the rows were in the fit, so this SD is narrower than a new sample's errors and the charts alarm sooner" : ""}. EWMA limits ±${c.options.limitMultiplier} SDs of the EWMA, with its exact start-up variance (λ ${c.options.lambda}); CUSUM in those SDs, k ${c.options.allowance}, alarm beyond ±${c.options.decisionInterval}. An alarm does not reset the chart. A check without a reference pauses the chart.`,
    ]);
  } else if (r.mode === "process") {
    items.push([
      strong("EWMA and CUSUM"),
      `: reference = your set point ${sig(r.setPoint)}${unit} and your process SD ${sig(r.processSd)}${unit} (not the model's): each check charts (prediction − set point) / SD. EWMA limits ±${c.options.limitMultiplier} SDs of the EWMA (λ ${c.options.lambda}); CUSUM k ${c.options.allowance}, alarm beyond ±${c.options.decisionInterval}.`,
    ]);
  } else {
    items.push([strong("No EWMA or CUSUM"), `: the sequence has no references${r.blind ? " that may be shown (blind)" : ""} and no set point and process SD were given (see the note above).`]);
  }
  items.push([
    strong("T²"),
    `: Hotelling T² over the model's ${r.calibration.settings.lv} components; the F limit for a `,
    em("new"),
    ` sample at ${conf}, A(N² − 1)/(N(N − A)) F⁻¹(c; A, N − A) with N = ${r.calibration.rows} calibration rows: ${Number.isFinite(L.t2) ? sig(L.t2, 5) : "undefined for this model"}.`,
  ]);
  items.push([
    strong("Q"),
    `: squared residual of the preprocessed spectrum off the model; limit at ${conf} by Jackson & Mudholkar from the calibration's own (in-sample) residuals: ${Number.isFinite(L.q) ? sig(L.q, 5) : "undefined for this model"}${Number.isFinite(L.qChiSquare) ? ` (Box's χ² ${sig(L.qChiSquare, 5)}, calibration percentile ${sig(L.qPercentile, 5)}, not used for the flags)` : ""}. In-sample residuals are smaller than a new spectrum's, so expect more than ${100 - Math.round(r.diagnostics.confidence * 100)} % of an unchanged process beyond it.`,
  ]);
  sayList($("chart-limits"), items);
  $("chart-ref-key").hidden = !r.withReferences;
  $("chart-target-key").hidden = r.mode !== "process";
  $("chart-ewma-cusum").hidden = !c;
  $("chart-nochart").hidden = Boolean(c);
  $("chart-nochart").textContent = c ? "" : `${noChartWhy(chartState.lastJob ?? {})} T² and Q below need neither.`;
  $("chart-ewma-title").textContent = r.mode === "residual" ? `EWMA of the residuals (${r.calibration.responseUnit || "response units"})` : "EWMA of (prediction − set point) / process SD";
  $("chart-cusum-title").textContent = r.mode === "residual" ? `CUSUM (in reference SDs: the ${fit ? "fit" : "cross-validated"} residual SD)` : "CUSUM (in your process SDs)";
  $("chart-ewma").setAttribute("aria-label", r.mode === "residual" ? "EWMA of the residuals with its limits" : "EWMA of (prediction minus your set point) divided by your process SD, with its limits");
  $("chart-cusum").setAttribute("aria-label", r.mode === "residual" ? `Two-sided CUSUM of the residuals, in ${fit ? "fit" : "cross-validated"} residual SDs, with the decision interval` : "Two-sided CUSUM of (prediction minus your set point) in your process SDs, with the decision interval");
  for (const chart of chartCharts) chart.update();
  fillTable(
    $("chart-table"),
    ["Check", "Id", "Prediction", ...(r.withReferences ? ["Reference"] : []), ...(c ? ["EWMA", "Lower", "Upper", "EWMA alarm", "C⁺", "C⁻", "CUSUM alarm"] : []), "T²", "T² / limit", "Q", "Q / limit"],
    r.ids.map((id, i) => [
      String(i + 1),
      id,
      sig(r.predictions[i], 5),
      ...(r.withReferences ? [r.references[i] === null ? "–" : sig(r.references[i], 5)] : []),
      ...(c ? [sig(c.ewma[i], 4), sig(c.lowerLimit[i], 4), sig(c.upperLimit[i], 4), c.ewmaAlarm[i] ? "yes" : "", sig(c.cusumPositive[i], 3), sig(c.cusumNegative[i], 3), c.cusumAlarm[i] ? "yes" : ""] : []),
      sig(r.diagnostics.t2[i], 4),
      sig(r.diagnostics.t2Ratio[i], 3),
      sig(r.diagnostics.q[i], 4),
      sig(r.diagnostics.qRatio[i], 3),
    ]),
  );
  chartCode();
}

const checkModel = (build) => () => {
  const r = chartState.result;
  if (!r) return null;
  const built = build(r);
  if (!built) return null;
  return { x: r.ids.map((_, i) => i + 1), xLabel: "check", ...built, describe: (i) => describeCheck(r, i) };
};

function describeCheck(r, i) {
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const d = r.diagnostics;
  return (
    `Check ${i + 1} (${r.ids[i]}): prediction ${sig(r.predictions[i], 5)}${unit}` +
    `${r.withReferences ? `, reference ${r.references[i] === null ? "–" : sig(r.references[i], 5)}` : ""}; ` +
    (c ? `EWMA ${sig(c.ewma[i], 4)} (limits ${sig(c.lowerLimit[i], 4)} to ${sig(c.upperLimit[i], 4)})${c.ewmaAlarm[i] ? ", ALARM" : ""}; CUSUM ${sig(c.cusumPositive[i], 3)} / ${sig(c.cusumNegative[i], 3)}${c.cusumAlarm[i] ? ", ALARM" : ""}; ` : "") +
    `T² ${sig(d.t2[i], 4)} (${sig(d.t2Ratio[i], 3)} of its limit), Q ${sig(d.q[i], 4)} (${sig(d.qRatio[i], 3)}).`
  );
}

const alarmMarks = (flags, values) => flags.flatMap((a, i) => (a ? [{ index: i, y: values[i], kind: "alarm" }] : []));

const chartCharts = [
  new SeriesChart(
    $("chart-pred"),
    $("chart-readout"),
    checkModel((r) => ({
      yLabel: r.calibration.responseName ? `${r.calibration.responseName}${r.calibration.responseUnit ? ` (${r.calibration.responseUnit})` : ""}` : "prediction",
      x: r.orderX,
      xLabel: r.orderLabel,
      band: r.checks.range.every((v) => v !== null) ? r.checks.range : null,
      marks: alarmMarks(r.checks.flagged, r.predictions),
      series: [{ y: r.predictions, color: "series1", points: true }, ...(r.withReferences ? [{ y: r.references, color: "series3", pointsOnly: true }] : [])],
      hlines: r.mode === "process" ? [{ y: r.setPoint }] : [],
    })),
  ),
  new SeriesChart(
    $("chart-ewma"),
    $("chart-readout"),
    checkModel((r) =>
      r.chart
        ? {
            yLabel: r.mode === "residual" ? "EWMA of residuals" : "EWMA (process SDs)",
            series: [
              { y: r.chart.ewma, color: "series1", points: true },
              { y: r.chart.upperLimit, color: "ink2", dash: true, width: 1.25 },
              { y: r.chart.lowerLimit, color: "ink2", dash: true, width: 1.25 },
            ],
            marks: alarmMarks(r.chart.ewmaAlarm, r.chart.ewma),
          }
        : null,
    ),
  ),
  new SeriesChart(
    $("chart-cusum"),
    $("chart-readout"),
    checkModel((r) =>
      r.chart
        ? {
            yLabel: r.mode === "residual" ? "CUSUM (reference SDs)" : "CUSUM (process SDs)",
            series: [
              { y: r.chart.cusumPositive, color: "series1" },
              { y: r.chart.cusumNegative, color: "series2" },
            ],
            hlines: [{ y: r.chart.options.decisionInterval }, { y: -r.chart.options.decisionInterval }],
            marks: r.chart.cusumAlarm.flatMap((a, i) => (a ? [{ index: i, y: Math.abs(r.chart.cusumPositive[i]) >= Math.abs(r.chart.cusumNegative[i]) ? r.chart.cusumPositive[i] : r.chart.cusumNegative[i], kind: "alarm" }] : [])),
          }
        : null,
    ),
  ),
  new SeriesChart(
    $("chart-tq"),
    $("chart-readout"),
    checkModel((r) => ({
      yLabel: "value / limit",
      series: [
        { y: r.diagnostics.t2Ratio, color: "series1", points: true },
        { y: r.diagnostics.qRatio, color: "series2", points: true },
      ],
      hlines: [{ y: 1 }],
      marks: r.ids.flatMap((_, i) => {
        const t = r.diagnostics.t2Ratio[i];
        const q = r.diagnostics.qRatio[i];
        return r.checks.flags.t2[i] || r.checks.flags.q[i] ? [{ index: i, y: Math.max(t ?? 0, q ?? 0), kind: "alarm" }] : [];
      }),
    })),
  ),
];
// One check is read on every chart: a tap on any selects it on all.
for (const chart of chartCharts) {
  const select = chart.select.bind(chart);
  chart.select = (index) => {
    for (const other of chartCharts) {
      other.selected = index;
      other.chart.paint();
    }
    select(index);
  };
  chart.onMark = (index) => markRow(index);
}
// The ring is the mark of the table and of Next flagged: on the predictions only (the other charts show the line).
for (const chart of chartCharts.slice(1)) Object.defineProperty(chart, "marked", { get: () => null, set() {} });

// ---- predict new spectra: the checks, the marked row, T² against Q, the table and the exports

/**
 * T² against Q of the calibration and the new rows, with both limits; on log
 * axes when every value is above 0, as patworks.app.Predict draws it. A tap
 * marks the nearest new row; on a calibration row it names it.
 */
const influenceChart = {
  points: [],
  limits: [null, null],
  log: false,
  chart: null,
  update() {
    const r = chartState.result;
    const d = r?.diagnostics;
    this.points = [];
    if (r) {
      d.calibration.ids.forEach((id, index) => this.points.push({ id, index, calibration: true, t2: d.calibration.t2[index], q: d.calibration.q[index] }));
      r.ids.forEach((id, index) => this.points.push({ id, index, calibration: false, t2: d.t2[index], q: d.q[index] }));
      this.points = this.points.filter((p) => p.t2 !== null && p.q !== null);
    }
    this.log = this.points.length > 0 && this.points.every((p) => p.t2 > 0 && p.q > 0);
    const t = (v) => (Number.isFinite(v) ? (this.log ? Math.log10(v) : v) : null);
    for (const p of this.points) [p.x, p.y] = [t(p.t2), t(p.q)];
    this.limits = r ? [t(d.limits.t2), t(d.limits.q)] : [null, null];
    const range = (values, limit) => {
      const all = [...values, ...(limit === null ? [] : [limit])];
      return all.length ? padded(all.reduce((a, b) => Math.min(a, b)), all.reduce((a, b) => Math.max(a, b))) : [0, 1];
    };
    this.chart.setDomain(range(this.points.map((p) => p.x), this.limits[0]), range(this.points.map((p) => p.y), this.limits[1]));
    this.chart.render();
  },
  draw(ctx, chart) {
    const p = chart.plot;
    ctx.strokeStyle = chart.theme.ink2;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    const [x, y] = this.limits;
    if (x !== null) (ctx.moveTo(chart.sx(x), p.y), ctx.lineTo(chart.sx(x), p.y + p.h));
    if (y !== null) (ctx.moveTo(p.x, chart.sy(y)), ctx.lineTo(p.x + p.w, chart.sy(y)));
    ctx.stroke();
    ctx.setLineDash([]);
    const flagged = chartState.result?.checks.flagged ?? [];
    const layer = (point) => (point.calibration ? 0 : flagged[point.index] ? 2 : 1);
    for (let k = 0; k < 3; k++) {
      for (const point of this.points) {
        if (layer(point) !== k) continue;
        ctx.beginPath();
        ctx.arc(chart.sx(point.x), chart.sy(point.y), k ? 4 : 3.5, 0, 2 * Math.PI);
        if (k) {
          ctx.fillStyle = k === 2 ? critical(chart.canvas) : chart.theme.series1;
          ctx.fill();
        } else {
          ctx.strokeStyle = chart.theme.ink2;
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }
    }
  },
  overlay(ctx, chart) {
    const point = this.points.find((p) => !p.calibration && p.index === chartState.marked);
    if (point) ring(ctx, chart, chart.sx(point.x), chart.sy(point.y));
  },
  /** The nearest point within a finger's width; a new row wins a tie with a calibration row. */
  pick(position) {
    let best = null;
    for (const point of this.points) {
      const away = Math.hypot(this.chart.sx(point.x) - position.px, this.chart.sy(point.y) - position.py);
      if (away <= 24 && (!best || away < best.away || (away === best.away && best.point.calibration))) best = { point, away };
    }
    if (!best) return markRow(null);
    const { point } = best;
    if (!point.calibration) return markRow(point.index);
    $("chart-readout").textContent = `Calibration row ${point.id} (it sets the limits): T² ${sig(point.t2, 4)}, Q ${sig(point.q, 4)}.`;
    $("predict-mark").textContent = `Calibration row ${point.id} (it sets the limits): T² ${sig(point.t2, 4)}, Q ${sig(point.q, 4)}.`;
  },
};
influenceChart.chart = new Chart($("predict-influence"), {
  margin: { left: 64, right: 16, top: 12, bottom: 42 },
  xLabel: () => `${influenceChart.log ? "log₁₀ " : ""}Hotelling T²`,
  yLabel: () => `${influenceChart.log ? "log₁₀ " : ""}Q residual`,
  draw: (ctx, chart) => influenceChart.draw(ctx, chart),
  overlay: (ctx, chart) => influenceChart.overlay(ctx, chart),
  onClick: (position) => influenceChart.pick(position),
});

/** The marked row in words, its reason included (nothing of a hidden reference). */
function markParts(r, i) {
  const reason = r.checks.reasons[i];
  return [
    strong(r.ids[i]),
    ` · check ${i + 1}${r.orderText ? ` · ${r.orderText[i]}` : ""} · predicted ${sig(r.predictions[i], 4)}${r.withReferences ? ` · reference ${sig(r.references[i], 4)}` : ""}${r.gaps?.rows[i] ? ` · ${rowGaps(r, i)}` : ""}. `,
    reason ? strong(`Flagged: ${reason}.`, "alarm") : "No check failed.",
  ];
}

/** Mark new row `index` in every view (null: none); `reveal` scrolls its table row into the table's box. */
function markRow(index, { reveal = true } = {}) {
  const r = chartState.result;
  if (!r) return;
  chartState.marked = index;
  $("predict-clear").disabled = index === null;
  if (index === null) $("predict-mark").textContent = r.checks.count ? "Tap a point or a row, or Next flagged." : "Tap a point or a row.";
  else say($("predict-mark"), markParts(r, index));
  chartCharts[0].marked = index;
  if (index !== null) chartCharts[0].select(index);
  else {
    for (const chart of chartCharts) {
      chart.selected = null;
      chart.chart.paint();
    }
    $("chart-readout").textContent = "Tap a chart to read a check.";
  }
  influenceChart.chart.paint();
  let shown = null;
  for (const row of $("predict-table").querySelectorAll("tbody tr[data-row]")) {
    const on = Number(row.dataset.row) === index;
    row.classList.toggle("selected", on);
    row.querySelector("button").setAttribute("aria-pressed", String(on));
    if (on) shown = row;
  }
  if (shown && reveal) {
    // Only the table's own box scrolls: the page stays where the finger is.
    const box = shown.closest(".table-scroll");
    const head = box.querySelector("thead").offsetHeight;
    if (shown.offsetTop - head < box.scrollTop) box.scrollTop = shown.offsetTop - head;
    else if (shown.offsetTop + shown.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = shown.offsetTop + shown.offsetHeight - box.clientHeight;
  }
}

/** The next flagged row after the marked one, around to the first. */
function nextFlagged() {
  const r = chartState.result;
  if (!r) return;
  const rows = r.checks.flagged.flatMap((f, i) => (f ? [i] : []));
  if (!rows.length) {
    $("predict-mark").textContent = "No new row is flagged.";
    return;
  }
  markRow(rows.find((i) => i > (chartState.marked ?? -1)) ?? rows[0]);
}

function showPredictions(r) {
  const { flags, range, rule, skipped, count } = r.checks;
  const L = r.diagnostics.limits;
  const percent = `${Math.round(r.diagnostics.confidence * 100)} %`;
  const hits = (name) => flags[name].filter(Boolean).length;
  say($("predict-title"), [`Which predictions to trust: ${count ? "" : "no row "}`, count ? strong(`${count} of ${plural(r.ids.length, "row")}`, "alarm") : "", " flagged"]);
  sayLines($("predict-checks"), [
    skipped.includes("t2") ? "T²: not checked, the model has no T² limit." : `T² above ${sig(L.t2, 3)} (${percent}, new-row limit): ${hits("t2")}`,
    skipped.includes("q") ? "Q: not checked, the model has no Q limit." : `Q above ${sig(L.q, 3)} (${percent}): ${hits("q")}`,
    skipped.includes("range") ? "Range: not checked." : `Outside the calibration range ${sig(range[0], 3)} to ${sig(range[1], 3)}: ${hits("range")}`,
    rule === "none"
      ? "Chart alarms: not flagged (choose under the sequence)."
      : skipped.includes("chart")
        ? `${rule.toUpperCase()} alarm: not checked, there is no chart${r.blind ? " (the references are hidden)" : ""}.`
        : `${rule.toUpperCase()} alarm: ${hits("chart")}`,
  ]);
  const s = r.statistics;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  $("predict-accuracy-note").hidden = !s;
  $("predict-stats-download").disabled = !s;
  if (s) {
    say($("predict-accuracy"), [
      strong(`RMSEP ${ratio(s.rmse, 4)}`), ` · bias ${ratio(s.bias, 3)} · SEP ${ratio(s.sep, 4)}${unit} · R² ${fixed(s.r2, 3)} · N ${s.n} · `,
      strong(`RPDP (SD/RMSE) ${ratio(s.rpd, 4)}`), ` · reference SD ${ratio(s.referenceSD, 4)}${unit}`,
    ]);
  } else {
    $("predict-accuracy").textContent = r.blind
      ? "Accuracy: hidden (blind)."
      : r.withReferences
        ? "Accuracy: fewer than two new rows have a reference."
        : "Accuracy: the new spectra have no references.";
  }
  $("chart-range-key").hidden = skipped.includes("range");
  $("chart-pred-title").textContent = { row: "Predictions by check", time: "Predictions over time", column: `Predictions over ${r.orderLabel}` }[r.orderKind];
  $("predict-next").disabled = !count;
  fillPredictions();
  influenceChart.update();
  markRow(null);
}

/** A statistic in words; an exact fit's RPD is infinite. */
const ratio = (v, digits) => (v === Infinity ? "Inf" : sig(v, digits));

function fillPredictions() {
  const r = chartState.result;
  if (!r) return;
  const only = $("predict-only").checked;
  const ordered = r.orderText !== null;
  const head = document.createElement("thead");
  const top = document.createElement("tr");
  const headers = [["Check"], ["Id", "id"], ["Reason", "reason"], ...(ordered ? [[r.orderKind === "time" ? "Time" : r.sequence.orderColumn.header]] : []), ["Predicted"], ...(r.withReferences ? [["Reference"], ["Residual"]] : []), ["T²"], ["Q"], ...(r.gaps ? [["Gaps"]] : [])];
  for (const [text, className] of headers) {
    const th = node("th", text, className);
    th.scope = "col";
    top.append(th);
  }
  head.append(top);
  const body = document.createElement("tbody");
  r.ids.forEach((id, i) => {
    if (only && !r.checks.flagged[i]) return;
    const row = document.createElement("tr");
    row.dataset.row = String(i);
    if (r.checks.flagged[i]) row.classList.add("flagged");
    const name = document.createElement("td");
    name.className = "id";
    const button = node("button", id);
    button.type = "button";
    button.title = id;
    button.setAttribute("aria-pressed", "false");
    name.append(button);
    row.append(
      node("td", String(i + 1)),
      name,
      node("td", r.checks.reasons[i], "reason"),
      ...(ordered ? [node("td", r.orderKind === "column" && r.sequence.orderColumn.kind === "number" ? sig(Number(r.orderText[i]), 6) : r.orderText[i])] : []),
      node("td", sig(r.predictions[i], 4)),
      ...(r.withReferences ? [node("td", sig(r.references[i], 4)), node("td", sig(r.residuals[i], 3))] : []),
      node("td", sig(r.diagnostics.t2[i], 3)),
      node("td", sig(r.diagnostics.q[i], 3)),
      ...(r.gaps ? [node("td", rowGaps(r, i))] : []),
    );
    body.append(row);
  });
  if (!body.children.length) {
    const row = document.createElement("tr");
    const td = node("td", "No new row is flagged.", "empty");
    td.colSpan = headers.length;
    row.append(td);
    body.append(row);
  }
  $("predict-table").replaceChildren(head, body);
}

/** The predictions with every check, at full precision. A hidden reference leaves its cells empty and references_hidden 1. */
function predictionsCsv() {
  const r = chartState.result;
  const d = r.diagnostics;
  const L = d.limits;
  const { flags, range, rule, skipped, flagged, reasons } = r.checks;
  const lines = [
    [
      "check", "source_row", "id", "order", "predicted", "reference", "residual", "t2", "t2_limit_new_sample", "t2_flag", "q", "q_limit", "q_flag",
      "calibration_min", "calibration_max", "range_flag", "chart_rule", "chart_flag", "flagged", "reason", "confidence", "references_hidden", ...(r.gaps ? ["gaps_filled"] : []),
    ].join(","),
  ];
  const checked = (name, i) => (skipped.includes(name) ? "" : flag(flags[name][i]));
  r.ids.forEach((id, i) => {
    lines.push(
      [
        i + 1, r.sourceRows[i], csvCell(id), r.orderText ? csvCell(r.orderText[i]) : i + 1, num(r.predictions[i]), num(r.references[i]), num(r.residuals[i]),
        num(d.t2[i]), num(L.t2), checked("t2", i), num(d.q[i]), num(L.q), checked("q", i),
        num(range[0]), num(range[1]), checked("range", i), rule, rule === "none" ? "" : checked("chart", i), flag(flagged[i]), csvCell(reasons[i].replaceAll("T²", "T2")), d.confidence, flag(r.blind), ...(r.gaps ? [r.gaps.rows[i]] : []),
      ].join(","),
    );
  });
  return lines.join("\n") + "\n";
}

/** The accuracy line as a file: one row. */
function accuracyCsv() {
  const { statistics: s, calibration: c } = chartState.result;
  return [
    "response,unit,n,rmsep,bias,sep,r2,slope,intercept,syx,reference_sd,rpdp_sd_over_rmse",
    [csvCell(c.responseName ?? ""), csvCell(c.responseUnit ?? ""), s.n, ...[s.rmse, s.bias, s.sep, s.r2, s.slope, s.intercept, s.syx, s.referenceSD, s.rpd].map(infinite)].join(","),
    "",
  ].join("\n");
}

$("predict-next").addEventListener("click", nextFlagged);
$("predict-clear").addEventListener("click", () => markRow(null));
$("predict-only").addEventListener("change", () => {
  fillPredictions();
  markRow(chartState.marked);
});
$("predict-table").addEventListener("click", (event) => {
  const row = event.target.closest("tr[data-row]");
  if (row) markRow(Number(row.dataset.row), { reveal: false });
});
// F: the next flagged row; Esc: clear the mark (as in patworks.app.Predict), while the focus is in the results.
$("chart-result").addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || !chartState.result) return;
  if (event.key.toLowerCase() === "f") nextFlagged();
  else if (event.key === "Escape" && chartState.marked !== null) markRow(null);
  else return;
  event.preventDefault();
});
const chartFileName = (kind) => {
  const r = chartState.result;
  const s = r.calibration.settings;
  return `patworks-${kind}-${slug(r.sequence.what)}-${s.model}-${s.lv}${s.model === "pcr" ? "pc" : "lv"}${r.blind ? "-blind" : ""}.csv`;
};
$("predict-download").addEventListener("click", () => chartState.result && download(chartFileName("predictions"), predictionsCsv()));
$("predict-stats-download").addEventListener("click", () => chartState.result?.statistics && download(chartFileName("accuracy"), accuracyCsv()));
// A column is the order or the references, not both: the latest choice takes it.
const columnChosen = (id) => ($(id).value === "" ? null : chartState.columns[Number($(id).value)].header);
$("seq-column").addEventListener("change", () => {
  const orderColumn = columnChosen("seq-column");
  const { sequence, referenceColumn } = chartState;
  if (sequence) openSequence(sequence, { orderColumn, referenceColumn: orderColumn !== null && orderColumn === referenceColumn ? undefined : referenceColumn });
});
$("seq-reference").addEventListener("change", () => {
  const referenceColumn = columnChosen("seq-reference");
  const { sequence, orderColumn } = chartState;
  if (sequence) openSequence(sequence, { referenceColumn, orderColumn: referenceColumn !== null && $("seq-column").selectedOptions[0]?.textContent === referenceColumn ? null : orderColumn });
});
$("seq-blind").addEventListener("change", applyBlind);
// The workbench in another tab made a study blind (or unblind); a page kept in memory and shown again has missed that.
window.addEventListener("storage", applyBlind);
window.addEventListener("pageshow", (event) => event.persisted && applyBlind());
document.addEventListener("visibilitychange", () => !document.hidden && applyBlind());

function chartCsv() {
  const r = chartState.result;
  const c = r.chart;
  const d = r.diagnostics;
  const L = d.limits;
  const header = [
    "check", "id", "predicted", "reference", "charted_value", "charted", "ewma", "ewma_lower_limit", "ewma_upper_limit", "ewma_alarm",
    "cusum_positive", "cusum_negative", "cusum_decision_interval", "cusum_alarm", "t2", "t2_limit_new_sample", "t2_beyond", "q", "q_limit_jackson_mudholkar_in_sample", "q_beyond",
    "chart_scale", "chart_reference", "set_point", "calibration_reproduces_saved_analysis", ...(r.gaps ? ["gaps_filled"] : []),
  ];
  const charted = { residual: "residual", process: "(prediction - set point) / process SD", none: "none" }[r.mode];
  const scaleWord = { residual: r.calibration.residualSource === "fit" ? "fit residual SD (no cross-validation)" : "cross-validated residual SD", process: "process SD (given)", none: "" }[r.mode];
  const scale = r.mode === "residual" ? c.referenceScale : r.mode === "process" ? r.processSd : null;
  const lines = [header.join(",")];
  const at = (array, i) => (array ? array[i] : null);
  r.ids.forEach((id, i) => {
    lines.push(
      [
        i + 1, csvCell(id), num(r.predictions[i]), num(r.references[i]), num(r.values[i]), csvCell(charted),
        num(at(c?.ewma, i)), num(at(c?.lowerLimit, i)), num(at(c?.upperLimit, i)), c ? flag(c.ewmaAlarm[i]) : "",
        num(at(c?.cusumPositive, i)), num(at(c?.cusumNegative, i)), c ? num(c.options.decisionInterval) : "", c ? flag(c.cusumAlarm[i]) : "",
        num(d.t2[i]), num(L.t2), d.t2Ratio[i] === null ? "" : flag(r.checks.flags.t2[i]), num(d.q[i]), num(L.q), d.qRatio[i] === null ? "" : flag(r.checks.flags.q[i]),
        num(scale), csvCell(scaleWord), num(r.setPoint), flag(reproduces(r.calibration)), ...(r.gaps ? [r.gaps.rows[i]] : []),
      ].join(","),
    );
  });
  return lines.join("\n") + "\n";
}

function chartCode() {
  const spec = calibrationSpec();
  const c = chartState.calibration;
  if (!c && spec.source !== "beer") {
    setCode("chart-code", "// Fit the calibration (and open a sequence) to see the code.");
    return;
  }
  const s = c?.settings ?? { preprocess: spec.preprocess, model: spec.model, from: spec.from, to: spec.to, lv: spec.lv, cvMethod: spec.cvMethod, folds: spec.folds, seed: 7201, excluded: [], excludedRanges: [] };
  const lv = s.lv === "auto" ? "/* the lowest RMSECV: fit the calibration to fix it */ 4" : s.lv;
  const calls = c?.stepsCode ?? preprocessCalls(isPreprocessToken(s.preprocess) ? s.preprocess : "none", null);
  const model = s.recipe ? JSON.stringify({ ...s.recipe.model, components: lv }) : s.model === "pcr" ? `pw.pcr({ components: ${lv}, scale: false, fitIntercept: true })` : `pw.pls({ components: ${lv}, scale: false })`;
  const cv = s.batches?.whole ? `{ foldIds }` : s.cvMethod === "loo" ? `{ method: "loo" }` : s.cvMethod === "kfold" ? `{ method: "kfold", folds: ${s.folds}, seed: ${s.seed} }` : `{ method: "${s.cvMethod}", folds: ${s.folds}, blockSize: 1 }`;
  // Gaps filled as when the spectra were opened, over the points that some spectrum has.
  const filled = c?.gaps ?? null;
  const within = filled && (filled.ends[0] || filled.ends[1]) ? `.window(${filled.from}, ${filled.to})` : "";
  const study = spec.source === "beer" || (spec.source === "analysis" && !c?.plan) ? { lines: [`const study = await pw.datasets.load("beer");`], needs: [] } : sourceCode(c?.plan, filled ? "opened" : "study", "none");
  if (filled) {
    study.lines.push(
      oneLine(`// ${filled.words}`),
      ...(filled.count && filled.by === "line" ? [`const fill = async (d) => (await pw.fittedImputer({ strategy: "interpolate" }).fit(d)).transform(d);`, `const study = await fill(opened${within});`] : [`const study = opened${within};`]),
    );
  }
  const seqSummary = chartState.seqSummary;
  const seqOrder = !seqSummary ? "none" : seqSummary.csv || seqSummary.example ? "none" : $("seq-order").value === "time" && seqSummary.timed ? "time" : "name";
  const seq = seqSummary ? sourceCode(seqSummary.plan, "sequence", seqOrder) : null;
  const hiddenHere = Boolean(seqSummary?.references) && ($("seq-blind").checked || sequenceHidden() || chartState.result?.blind === true);
  const crossValidated = s.cvMethod !== "none";
  const job = chartJob();
  const excluded = s.excluded ?? [];
  const chartOptions = `{ lambda: ${job.lambda}, limitMultiplier: ${job.limitMultiplier}, allowance: ${job.allowance}, decisionInterval: ${job.decisionInterval} }`;
  // (The batches that a step of a recipe reads, where the file does not have them.)
  const rows = c?.givenBatches ? "rows" : "cal";
  const lines = [
    `// Prediction control chart, as the Monitoring view computes it.`,
    ...needsLine([...study.needs, ...(c?.noChart ? [] : (seq?.needs ?? []))]),
    `const pw = await import("./patworks.js");`,
    `await pw.load();`,
    oneLine(`// 1) The calibration${c?.analysisName ? ` of ${c.analysisName}` : ""}.`),
    ...(study.lines ?? []),
    `const data = study.window(${s.from}, ${s.to});`,
    excluded.length
      ? `const excluded = [${excluded.map(codeString).join(", ")}];\nconst ${rows} = data.role("calibration").select(data.role("calibration").ids.filter((id) => !excluded.includes(id)));`
      : `const ${rows} = data.role("calibration");`,
    ...(c?.givenBatches ? [oneLine(`// The batches of the saved analysis, one per calibration row (${s.batches.name}): a step of the recipe reads them.`), `const cal = new pw.Dataset({ ...rows, groups: [${c.givenBatches.map(codeString).join(", ")}], groupName: ${codeString(s.batches.name)} });`] : []),
    `const template = pw.pipeline(${[...calls.map(callCode), model].join(", ")});`,
    ...(s.batches?.whole ? [oneLine(`// The folds of the saved analysis, one per calibration row: they keep whole batches (${s.batches.name}) together.`), `const foldIds = [${s.batches.foldIds.join(", ")}];`] : []),
    ...(crossValidated ? [`const cv = await pw.crossValidate(template, cal, ${cv});`] : []),
    `const fitted = await template.fit(cal);`,
    ...(crossValidated ? [`print(\`RMSECV \${cv.rmse.toFixed(4)}\`);`] : []),
  ];
  if (c?.noChart) lines.push(oneLine(`// 2) ${c.noChart}`));
  else if (seq) {
    const withRefs = seqSummary.references > 0 && !hiddenHere;
    if (hiddenHere) lines.push(`// (Blind: the new spectra's references are not used.)`);
    const process = !withRefs && Number.isFinite(job.setPoint) && job.processSd > 0;
    lines.push(`// 2) The sequence, in acquisition order, on the calibration's window.`, ...seq.lines, `const seq = ${filled?.count && filled.by === "line" && seqSummary.gaps ? `(await fill(sequence${within}))` : `sequence${within}`}.window(${s.from}, ${s.to});`, `const predicted = Array.from((await fitted.predict(seq)).values);`);
    if (withRefs) {
      lines.push(
        `// Reference distribution: the ${crossValidated ? "cross-validated" : "fit's own"} residuals of the calibration rows.`,
        `const reference = Array.from(${crossValidated ? "cv.predictions" : "(await fitted.predict(cal))"}.values, (p, i) => p - cal.y[i]);`,
        `const chart = pw.residualControlChart(${chartOptions}).fit(reference, { target: 0 });`,
        `const charted = predicted.map((p, i) => (Number.isFinite(seq.y[i]) ? p - seq.y[i] : null)); // residuals`,
      );
    } else if (process) {
      lines.push(
        `// No references: (prediction - your set point) / your process SD, on a reference of SD exactly 1.`,
        `const setPoint = ${job.setPoint}, processSd = ${job.processSd};`,
        `const chart = pw.residualControlChart(${chartOptions}).fit([-1, 0, 1], { target: 0 });`,
        `const charted = predicted.map((p) => (p - setPoint) / processSd);`,
      );
    } else {
      lines.push(`// No references, and no set point and process SD: no EWMA or CUSUM (the cross-validated residuals do not scale predictions).`);
    }
    if (withRefs || process) {
      lines.push(
        `const out = chart.update(charted);`,
        `print(\`first EWMA alarm at check \${out.ewmaAlarm.findIndex((a) => a[0]) + 1}, first CUSUM alarm at check \${out.cusumAlarm.findIndex((a) => a[0]) + 1} (0 = none)\`);`,
        `plot.line({ x: out.row.map((r) => r + 1), ys: [out.ewma, out.upperLimit, out.lowerLimit].map((g) => g.map((v) => v[0])), names: ["EWMA", "UCL", "LCL"], xLabel: "check", yLabel: "EWMA", title: "EWMA" });`,
      );
    }
    lines.push(
      `// T² (F limit for new samples) and Q (Jackson-Mudholkar, from the calibration's in-sample residuals) of the new spectra.`,
      `const d = await fitted.diagnostics(seq, { confidence: ${job.confidence} });`,
      `print(\`T² limit \${d.limits.t2.toFixed(3)}, Q limit \${d.limits.q.toExponential(3)}; beyond: \${d.rows.filter((r) => r.beyond).map((r) => r.id).join(", ") || "none"}\`);`,
      `// 3) Which predictions to trust: each new row with the checks it fails.`,
      `const range = [Math.min, Math.max].map((pick) => cal.y.reduce((a, b) => pick(a, b)));`,
      `const flagged = d.rows.map((row, i) => [seq.ids[i], [`,
      `  row.t2 > d.limits.t2 && "T²", row.q > d.limits.q && "Q", (predicted[i] < range[0] || predicted[i] > range[1]) && "range",${job.flagChart !== "none" && (withRefs || process) ? ` out.${job.flagChart}Alarm[i][0] && "${job.flagChart.toUpperCase()} alarm",` : ""}`,
      `].filter(Boolean)]).filter(([, checks]) => checks.length);`,
      `print(\`flagged \${flagged.length} of \${seq.rows}: \${flagged.map(([id, checks]) => \`\${id} (\${checks.join(", ")})\`).join("; ") || "none"}\`);`,
      ...(withRefs
        ? [
            `const known = [...seq.ids.keys()].filter((i) => Number.isFinite(seq.y[i]));`,
            `if (known.length >= 2) {`,
            `  const [s] = (await pw.regressionStatistics(known.map((i) => seq.y[i]), known.map((i) => predicted[i]))).summary;`,
            `  print(\`RMSEP \${s.rmse.toFixed(4)}, bias \${s.bias.toFixed(4)}, SEP \${s.sep.toFixed(4)}, R² \${s.r2.toFixed(4)}, RPDP (SD/RMSE) \${s.rpd.toFixed(4)}\`);`,
            `}`,
          ]
        : []),
    );
  } else lines.push(`// 2) Open a sequence to chart it.`);
  setCode("chart-code", lines.join("\n"));
}

function calibrationChanged(message) {
  chartState.calibration = null;
  chartState.pendingSpec = null;
  if (message) $("cal-text").textContent = message;
  chartCode();
}

$("cal-source").addEventListener("change", () => {
  // The spectra of one source are not those of another.
  chartState.calFiles = null;
  chartState.calSummary = null;
  if ($("cal-source").value === "beer") {
    $("cal-from").value = "400";
    $("cal-to").value = "2250";
  }
  calSourceShown();
  calibrationChanged("");
});
$("cal-analysis").addEventListener("change", (event) => {
  chartState.analysis = event.target.files[0] ?? null;
  event.target.value = "";
  calibrationChanged();
  calSourceShown();
  if (chartState.analysis) fitCalibration();
});
$("cal-files").addEventListener("change", (event) => {
  chartState.calFiles = [...event.target.files];
  event.target.value = "";
  calibrationChanged();
  calSourceShown();
  if ($("cal-source").value === "spectra") openCalibrationSpectra();
  else if (chartState.analysis) fitCalibration();
});
for (const id of ["cal-pre", "cal-from", "cal-to", "cal-model", "cal-lv", "cal-cv", "cal-folds"]) {
  $(id).addEventListener("change", () => calibrationChanged("Settings changed: fit the calibration again (Chart the sequence also fits it)."));
}
$("cal-fit").addEventListener("click", fitCalibration);
$("seq-files").addEventListener("change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  if (files.length) openSequence({ files });
});
$("seq-example-drift").addEventListener("click", () => openSequence({ example: "drift" }));
$("seq-example-band").addEventListener("click", () => openSequence({ example: "band" }));
for (const id of ["seq-order", "chart-lambda", "chart-limit", "chart-k", "chart-h", "chart-confidence", "chart-setpoint", "chart-sd", "chart-flag"]) $(id).addEventListener("change", chartCode);
$("chart-run").addEventListener("click", runChart);
$("chart-stop").addEventListener("click", () => runners.chart.stop());
$("chart-download").addEventListener("click", () => {
  const r = chartState.result;
  if (!r) return;
  download(`patworks-control-chart-${slug(r.sequence.what)}-${r.calibration.settings.model}-${r.calibration.settings.lv}${r.calibration.settings.model === "pcr" ? "pc" : "lv"}-${r.mode}.csv`, chartCsv());
});
wireCopy("chart-copy", "chart-code");

// ================================================================== 3. batch monitor

const batchState = { reference: null, batch: null, refSummary: null, batchSummary: null, result: null };

async function openBatch(part, source) {
  const summaryKey = part === "reference" ? "refSummary" : "batchSummary";
  batchState[part] = source;
  $("batch-source").textContent = waitingText(runners.batch, "Reading…");
  try {
    const out = await runners.batch.run({ kind: "open", source });
    if (batchState[part] !== source) return;
    batchState[summaryKey] = out.summary;
    if (part === "reference" || !Number.isFinite(numberOf("batch-from"))) {
      $("batch-from").value = out.summary.axisMin;
      $("batch-to").value = out.summary.axisMax;
    }
  } catch (error) {
    if (batchState[part] !== source) return;
    batchState[part] = null;
    batchState[summaryKey] = null;
    sayError("batch-source", error, "Not opened: ");
    return;
  }
  batchSourceText();
  batchCode();
}

function batchSourceText() {
  const r = batchState.refSummary;
  const b = batchState.batchSummary;
  $("batch-source").textContent = [
    r ? `Reference: ${sourceText(r).replace(/ They stay on this device\.$/, "")}` : "No reference spectra yet.",
    b ? `New batch: ${sourceText(b).replace(/ They stay on this device\.$/, "")}` : "No new batch yet.",
    r || b ? "They stay on this device." : "",
  ].join(" ");
}

function batchJob() {
  return {
    kind: "batch",
    reference: batchState.reference,
    batch: batchState.batch,
    preprocess: $("batch-pre").value,
    from: numberOf("batch-from"),
    to: numberOf("batch-to"),
    numComponents: Math.round(numberOf("batch-components")),
    confidence: Number($("batch-confidence").value),
    limitMethod: $("batch-limits").value,
    numBins: Math.round(numberOf("batch-bins")),
    psiThreshold: numberOf("batch-psi"),
    meanShiftThreshold: numberOf("batch-shift"),
  };
}

runners.batch.onChange((runner) => {
  $("batch-stop").disabled = !runner.busy;
  $("batch-run").disabled = runner.busy;
});

async function runBatch() {
  if (!batchState.reference || !batchState.batch) {
    $("batch-status").textContent = "Open the reference spectra and a new batch first (or use the example).";
    return;
  }
  $("batch-status").textContent = waitingText(runners.batch, "Computing in the worker…");
  try {
    const out = await runners.batch.run(batchJob());
    batchState.result = out;
    showBatch(out);
    $("batch-status").textContent = "Done in a worker.";
  } catch (error) {
    sayError("batch-status", error);
  }
}

function showBatch(r) {
  $("batch-result").hidden = false;
  const conf = `${Math.round(r.options.confidence * 100)} %`;
  const qBeyond = r.qExceeded.filter(Boolean).length;
  const tBeyond = r.t2Exceeded.filter(Boolean).length;
  const psiFlagged = r.psi.filter((v) => v !== null && v > r.options.psiThreshold).length;
  const shifted = r.standardizedMeanShift.filter((v) => v !== null && Math.abs(v) > r.options.meanShiftThreshold).length;
  const method =
    r.options.limitMethod === "crossvalidated"
      ? `cross-validated: the ⌈c(n + 1)⌉-th smallest held-out distance of the ${r.numSamples} reference rows (${r.thresholdMethod ?? "held out"})`
      : `resubstitution: the ⌈cn⌉-th in-sample distance of the ${r.numSamples} reference rows`;
  say($("batch-text"), [
    `PCA of the ${r.numSamples} reference spectra (${r.preprocessText}, then standardised), ${plural(r.numComponents, "component")}. Limits at ${conf}, ${method}: Q ${sig(r.qLimit, 5)}, T² ${r.definedT2 ? sig(r.t2Limit, 5) : "undefined"}. `,
    `New batch, ${plural(r.ids.length, "spectrum", "spectra")}: `,
    strong(String(qBeyond), "alarm"),
    " beyond the Q limit, ",
    strong(String(tBeyond), "alarm"),
    ` beyond the T² limit. Per variable: ${psiFlagged} of ${r.psi.length} with PSI above ${r.options.psiThreshold}, ${shifted} with a mean shift beyond ±${r.options.meanShiftThreshold} reference SDs. Batch flags: PSI `,
    strong(r.psiFlag ? "raised" : "not raised"),
    ", mean shift ",
    strong(r.meanShiftFlag ? "raised" : "not raised"),
    `. The streaming monitor, one spectrum at a time, gives ${r.stream.same ? "the same" : "NOT the same"} Q, T², flags and PSI (largest difference ${r.stream.maxDifference === 0 ? "0" : sig(r.stream.maxDifference)}).`,
    ...(r.warnings?.length ? [` ${r.warnings.join(" ")}`] : []),
  ]);
  for (const chart of batchCharts) chart.update();
  fillTable(
    $("batch-table"),
    ["Spectrum", "Id", "Q", "Q / limit", "Q beyond", "T²", "T² / limit", "T² beyond"],
    r.ids.map((id, i) => [String(i + 1), id, sig(r.q[i], 5), sig(r.q[i] / r.qLimit, 3), r.qExceeded[i] ? "yes" : "", sig(r.t2[i], 5), r.definedT2 ? sig(r.t2[i] / r.t2Limit, 3) : "–", r.t2Exceeded[i] ? "yes" : ""]),
  );
  batchCode();
}

const batchCharts = [
  new SeriesChart($("batch-tq"), $("batch-readout"), () => {
    const r = batchState.result;
    if (!r) return null;
    const qr = r.q.map((v) => (v === null ? null : v / r.qLimit));
    const tr = r.t2.map((v) => (v === null || !r.definedT2 ? null : v / r.t2Limit));
    return {
      x: r.ids.map((_, i) => i + 1),
      xLabel: "spectrum of the new batch",
      yLabel: "value / limit",
      series: [
        { y: tr, color: "series1", points: true },
        { y: qr, color: "series2", points: true },
      ],
      hlines: [{ y: 1 }],
      marks: r.ids.flatMap((_, i) => (r.qExceeded[i] || r.t2Exceeded[i] ? [{ index: i, y: Math.max(qr[i] ?? 0, tr[i] ?? 0), kind: "alarm" }] : [])),
      describe: (i) => `${r.ids[i]}: Q ${sig(r.q[i], 5)} (limit ${sig(r.qLimit, 5)})${r.qExceeded[i] ? ", beyond" : ""}; T² ${sig(r.t2[i], 5)} (limit ${sig(r.t2Limit, 5)})${r.t2Exceeded[i] ? ", beyond" : ""}.`,
    };
  }),
  new SeriesChart($("batch-vars"), $("batch-readout"), () => {
    const r = batchState.result;
    if (!r) return null;
    const unit = r.axisUnit ? ` ${r.axisUnit}` : "";
    return {
      x: r.axis,
      xLabel: `${r.axisName || "axis"}${unit ? ` (${r.axisUnit})` : ""}`,
      yLabel: "PSI; |shift| / flag",
      series: [
        { y: r.psi, color: "series1" },
        { y: r.standardizedMeanShift.map((v) => (v === null ? null : Math.abs(v) / r.options.meanShiftThreshold)), color: "series2" },
      ],
      hlines: [{ y: r.options.psiThreshold }],
      describe: (j) => `${sig(r.axis[j], 6)}${unit}: PSI ${sig(r.psi[j], 4)}${r.psi[j] > r.options.psiThreshold ? " (above the flag)" : ""}; mean shift ${sig(r.standardizedMeanShift[j], 4)} reference SDs.`,
    };
  }),
];

function batchCsv() {
  const r = batchState.result;
  const lines = [["spectrum", "id", "q", "q_limit", "q_beyond", "t2", "t2_limit", "t2_beyond", "limit_method", "confidence"].join(",")];
  r.ids.forEach((id, i) => lines.push([i + 1, csvCell(id), num(r.q[i]), num(r.qLimit), flag(r.qExceeded[i]), num(r.t2[i]), r.definedT2 ? num(r.t2Limit) : "", flag(r.t2Exceeded[i]), r.options.limitMethod, num(r.options.confidence)].join(",")));
  return lines.join("\n") + "\n";
}

function batchVarsCsv() {
  const r = batchState.result;
  const axis = `${slug(r.axisName || "axis")}${r.axisUnit ? `_${slug(r.axisUnit)}` : ""}`.replace(/-/g, "_");
  const lines = [[axis, "psi", "psi_threshold", "psi_above", "standardized_mean_shift", "mean_shift_threshold", "mean_shift_beyond"].join(",")];
  r.axis.forEach((x, j) => {
    const psi = r.psi[j];
    const shift = r.standardizedMeanShift[j];
    lines.push([num(x), num(psi), num(r.options.psiThreshold), psi === null ? "" : flag(psi > r.options.psiThreshold), num(shift), num(r.options.meanShiftThreshold), shift === null ? "" : flag(Math.abs(shift) > r.options.meanShiftThreshold)].join(","));
  });
  return lines.join("\n") + "\n";
}

function batchCode() {
  const r = batchState.refSummary;
  const b = batchState.batchSummary;
  if (!r || !b) {
    setCode("batch-code", "// Open the reference spectra and a new batch (or use the example) to see the code.");
    return;
  }
  const job = batchJob();
  const ref = sourceCode(r.plan, "reference", "none");
  const nb = sourceCode(b.plan, "batch", "none");
  setCode(
    "batch-code",
    [
      `// Batch monitor, as the Monitoring view computes it.`,
      ...needsLine([...ref.needs, ...nb.needs]),
      `const pw = await import("./patworks.js");`,
      `await pw.load();`,
      ...ref.lines,
      ...nb.lines,
      `const monitor = await pw.batchMonitor({ numComponents: ${job.numComponents}, confidence: ${job.confidence}, limitMethod: ${JSON.stringify(job.limitMethod)}, numBins: ${job.numBins}, psiThreshold: ${job.psiThreshold}, meanShiftThreshold: ${job.meanShiftThreshold}, preprocessing: ${stepsCode(job.preprocess)} })`,
      `  .fit(reference.window(${job.from}, ${job.to}));`,
      `const report = await monitor.compare(batch.window(${job.from}, ${job.to}));`,
      `print(\`limits: Q \${report.qLimit.toExponential(4)}, T² \${report.t2Limit.toFixed(4)}; beyond Q: \${report.qExceeded.filter(Boolean).length}, beyond T²: \${report.t2Exceeded.filter(Boolean).length}; PSI flag \${report.psiFlag}, mean-shift flag \${report.meanShiftFlag}\`);`,
      `monitor.dispose();`,
    ].join("\n"),
  );
}

$("batch-ref-files").addEventListener("change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  if (files.length) openBatch("reference", { files });
});
$("batch-new-files").addEventListener("change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  if (files.length) openBatch("batch", { files });
});
$("batch-example").addEventListener("click", () => {
  openBatch("reference", { example: "beer-calibration" });
  openBatch("batch", { example: "beer-test" });
});
for (const id of ["batch-pre", "batch-from", "batch-to", "batch-components", "batch-confidence", "batch-limits", "batch-bins", "batch-psi", "batch-shift"]) $(id).addEventListener("change", batchCode);
$("batch-run").addEventListener("click", runBatch);
$("batch-stop").addEventListener("click", () => runners.batch.stop());
$("batch-download").addEventListener("click", () => batchState.result && download(`patworks-batch-monitor-spectra-${slug(batchState.result.batch.what)}.csv`, batchCsv()));
$("batch-download-vars").addEventListener("click", () => batchState.result && download(`patworks-batch-monitor-variables-${slug(batchState.result.batch.what)}.csv`, batchVarsCsv()));
wireCopy("batch-copy", "batch-code");

// ================================================================== offline

/** The service worker protocol (sw.js PROTOCOL) whose copy holds every file of this view. */
const OFFLINE_PROTOCOL = 20;

async function registerOffline() {
  const status = $("offline-status");
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  const time = (iso) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  let refreshAsked = false;
  // (As in app.js registerOffline.)
  let earlier = null;
  let refused = null;
  let saved = false;
  const earlierCopy = () =>
    `${earlier.at ? `The offline copy is of an earlier version, from ${time(earlier.at)}` : "No offline copy yet"}; this version's ${
      refused && !saved ? `could not be saved (${refused})` : "is not saved"
    }. Every visit with a network tries to save the version published then.`;
  navigator.serviceWorker.addEventListener("message", ({ data, source }) => {
    if (data?.type === "install-failed") {
      refused = data.message;
      if (earlier) status.textContent = earlierCopy();
    } else if (data?.type === "refreshed") {
      saved = true;
      status.textContent = `Offline copy of this build saved in this browser, ${time(data.at)}.`;
    } else if (data?.type === "refresh-failed") status.textContent = `The offline copy could not be updated (${data.message}); the previous one, if any, is kept.`;
    else if (data?.type === "status") {
      earlier = (data.saved ?? data.protocol) >= OFFLINE_PROTOCOL ? null : data;
      saved ||= !earlier && Boolean(data.at);
      status.textContent = earlier && (data.at || refused)
        ? earlierCopy()
        : data.missing?.length
        ? `The offline copy is from an earlier version and lacks ${data.missing.length} files of this one; it is updated with a network.`
        : data.at
          ? `Offline copy in this browser from ${time(data.at)}.`
          : navigator.onLine
            ? "Saving an offline copy…"
            : "No offline copy yet: open this view once with a network.";
      // Only a worker of this version refreshes (see app.js registerOffline).
      if (data.protocol >= OFFLINE_PROTOCOL && navigator.onLine && !refreshAsked) {
        refreshAsked = true;
        source?.postMessage({ type: "refresh" });
      }
      if (earlier && navigator.onLine) navigator.serviceWorker.getRegistration().then((r) => r && !r.installing && !r.waiting && r.update()).catch(() => {});
    }
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => navigator.serviceWorker.controller?.postMessage({ type: "status" }));
  try {
    const registration = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    (registration.active ?? navigator.serviceWorker.controller)?.postMessage({ type: "status" });
  } catch {
    status.textContent = "";
  }
}

// ================================================================== start

fillChoices($("blend-pre"), BLEND_CHOICES, "none");
fillChoices($("cal-pre"), CAL_CHOICES, "snv");
fillChoices($("batch-pre"), BATCH_CHOICES, "none");
$("cal-lv").replaceChildren(new Option("auto (lowest RMSECV)", "auto"), ...Array.from({ length: 10 }, (_, k) => new Option(String(k + 1), String(k + 1), k === 3, k === 3)));
blendOptionsShown(null);
relativeShown();
$("blend-order").disabled = true;
calSourceShown();
blendCode();
chartCode();
batchCode();
for (const runner of Object.values(runners)) runner.changed();

window.patworksPage = { monitor: true };
// For tools/check_monitor_page.mjs: the results on screen, and the workers.
window.patworksMonitor = {
  get blend() {
    return blend.result;
  },
  get chart() {
    return chartState.result;
  },
  get calibration() {
    return chartState.calibration;
  },
  get batch() {
    return batchState.result;
  },
  runners,
};

// The engine starts in the first card's worker, so the line under the title can say it runs.
runners.blend.ensureWorker().then(
  () => ($("engine").textContent = "WebAssembly engine ready; computations run in workers on this device."),
  (error) => {
    $("engine").textContent = "Not running";
    const box = $("error");
    box.textContent = `The engine could not start: ${error.message}`;
    box.hidden = false;
  },
);
registerOffline();

// The monitoring view (monitor.html): blend end point (moving-block SD),
// prediction control charts (EWMA, CUSUM, T² and Q) and the batch monitor.
// This file owns the controls, the charts, the exports and the code panels;
// every number comes from patworks.js, run in monitor-worker.js (one worker
// per card, so Stop on one card ends only its run).

import { Chart, padded } from "./plot.js";
import { describePreprocess, isPreprocessToken, preprocessCalls } from "./analysis.js";

const $ = (id) => document.getElementById(id);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const fixed = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const sig = (v, d = 4) => (Number.isFinite(v) ? (Math.abs(v) >= 1e-3 && Math.abs(v) < 1e5 ? String(Number(v.toPrecision(d))) : v.toExponential(d - 1)) : "–");
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// ------------------------------------------------------------------ workers

let busyCount = 0;
function setBusy(delta) {
  busyCount += delta;
  if (busyCount > 0) document.body.dataset.busy = "1";
  else delete document.body.dataset.busy;
}

/** One card's worker: run(job, onProgress) resolves with the result; stop() ends the run at once. */
class Runner {
  constructor(name) {
    this.name = name;
    this.worker = null;
    this.pending = null;
    this.seq = 0;
  }

  start() {
    if (this.worker) return;
    this.worker = new Worker(new URL("./monitor-worker.js", import.meta.url), { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      this.worker.addEventListener("message", ({ data }) => {
        if (data.type === "ready") resolve();
        else if (data.type === "load-failed") reject(new Error(`The engine did not load in the worker: ${data.message}`));
        else if (data.seq === this.pending?.seq) {
          if (data.type === "progress") this.pending.progress?.(data);
          else if (data.type === "result") this.finish(null, data.out);
          else if (data.type === "error") this.finish(Object.assign(new Error(data.message), { code: data.code }));
        }
      });
      this.worker.addEventListener("error", (event) => {
        const error = new Error(`The worker failed: ${event.message || "it could not start"}.`);
        reject(error);
        this.finish(error);
      });
    });
    this.ready.catch(() => {});
  }

  finish(error, out) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    setBusy(-1);
    if (error) p.reject(error);
    else p.resolve(out);
  }

  async run(job, progress) {
    if (this.pending) this.stop();
    this.start();
    const seq = ++this.seq;
    setBusy(1);
    const promise = new Promise((resolve, reject) => (this.pending = { seq, resolve, reject, progress }));
    try {
      await this.ready;
    } catch (error) {
      this.finish(error);
      return promise;
    }
    if (this.pending?.seq === seq) this.worker.postMessage({ seq, job });
    return promise;
  }

  get running() {
    return Boolean(this.pending);
  }

  stop() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.finish(Object.assign(new Error("Stopped."), { stopped: true }));
  }
}

const runners = { blend: new Runner("blend"), chart: new Runner("chart"), batch: new Runner("batch") };

// ------------------------------------------------------------------ charts

const critical = (canvas) => getComputedStyle(canvas).getPropertyValue("--critical").trim() || "#dc3c3d";

/**
 * A line chart over checks (or scans): model() gives { x, xLabel, yLabel,
 * log, series: [{ y, color, dash, points }], hlines: [{ y, dash }],
 * marks: [{ index, y, kind: "alarm" | "hollow" }], describe(index) }.
 * Tapping (or pointing at) the chart selects the nearest check; its values
 * are written under the chart, so nothing depends on hovering.
 */
class SeriesChart {
  constructor(canvas, readout, model) {
    this.model = model;
    this.readout = readout;
    this.selected = null;
    this.chart = new Chart(canvas, {
      margin: { left: 64, right: 16, top: 12, bottom: 42 },
      xLabel: () => this.model()?.xLabel ?? "",
      yLabel: () => this.model()?.yLabel ?? "",
      draw: (ctx, chart) => this.draw(ctx, chart),
      overlay: (ctx, chart) => this.overlay(ctx, chart),
      onClick: (position) => this.pick(position),
      onMove: (position) => position.inside && this.pick(position),
    });
  }

  transform(v) {
    const m = this.model();
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    if (m.log) return v > 0 ? Math.log10(v) : null;
    return v;
  }

  update() {
    const m = this.model();
    if (!m) return;
    const xs = m.x.filter(Number.isFinite);
    const ys = [];
    for (const s of m.series) for (const v of s.y) if (this.transform(v) !== null) ys.push(this.transform(v));
    for (const h of m.hlines ?? []) if (this.transform(h.y) !== null) ys.push(this.transform(h.y));
    const x = xs.length ? padded(Math.min(...xs), Math.max(...xs), 0.03) : [0, 1];
    const y = ys.length ? padded(Math.min(...ys), Math.max(...ys)) : [0, 1];
    this.chart.setDomain(x, y);
    this.chart.render();
  }

  color(chart, name) {
    return name === "critical" ? critical(chart.canvas) : chart.theme[name] ?? chart.theme.series1;
  }

  draw(ctx, chart) {
    const m = this.model();
    if (!m) return;
    const p = chart.plot;
    for (const h of m.hlines ?? []) {
      const v = this.transform(h.y);
      if (v === null) continue;
      ctx.strokeStyle = chart.theme.ink2;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p.x, chart.sy(v));
      ctx.lineTo(p.x + p.w, chart.sy(v));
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
        s.y.forEach((v, i) => {
          const t = this.transform(v);
          if (t === null || !Number.isFinite(m.x[i])) {
            open = false;
            return;
          }
          const X = chart.sx(m.x[i]);
          const Y = chart.sy(t);
          if (open) ctx.lineTo(X, Y);
          else ctx.moveTo(X, Y);
          open = true;
        });
        ctx.stroke();
      }
      ctx.setLineDash([]);
      if (s.points || s.pointsOnly) {
        ctx.fillStyle = this.color(chart, s.color);
        s.y.forEach((v, i) => {
          const t = this.transform(v);
          if (t === null) return;
          ctx.beginPath();
          ctx.arc(chart.sx(m.x[i]), chart.sy(t), s.pointsOnly ? 3.5 : 2.5, 0, 2 * Math.PI);
          ctx.fill();
        });
      }
    }
    for (const mark of m.marks ?? []) {
      const t = this.transform(mark.y);
      const X = chart.sx(m.x[mark.index]);
      const Y = t === null ? p.y + p.h - 6 : chart.sy(t);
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
    const m = this.model();
    if (!m || this.selected === null || !Number.isFinite(m.x[this.selected])) return;
    const p = chart.plot;
    const X = Math.round(chart.sx(m.x[this.selected])) + 0.5;
    ctx.strokeStyle = chart.theme.ink2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(X, p.y);
    ctx.lineTo(X, p.y + p.h);
    ctx.stroke();
  }

  pick(position) {
    const m = this.model();
    if (!m || !m.x.length) return;
    let best = 0;
    for (let i = 1; i < m.x.length; i++) if (Math.abs(m.x[i] - position.x) < Math.abs(m.x[best] - position.x)) best = i;
    this.select(best);
  }

  select(index) {
    this.selected = index;
    this.chart.paint();
    if (this.readout) this.readout.textContent = this.model()?.describe?.(index) ?? "";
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
const callCode = ({ fn, options }) => (options ? `pw.${fn}({ ${Object.entries(options).map(([key, value]) => `${key}: ${codeValue(value)}`).join(", ")} })` : `pw.${fn}()`);
const stepsCode = (token) => `[${preprocessCalls(isPreprocessToken(token) ? token : "none", null).map(callCode).join(", ")}]`;
const names = (list) => `[${list.map((name) => JSON.stringify(name)).join(", ")}]`;

/** Code that reads a source into `name` (in acquisition order for instrument files), with what it needs. */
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
    return { needs: [plan.csv], lines: [`const ${name} = pw.datasets.fromCSV(files[${JSON.stringify(plan.csv)}], { name: ${JSON.stringify(plan.csv)} });`] };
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
  if (order === "none") {
    // As read: the readers' order (files by name), as the workbench and the worker read a study.
    return { needs, lines: [`let ${raw} = ${read};`, ...(plan.table ? [`${raw} = pw.datasets.withReferences(${raw}, files[${JSON.stringify(plan.table)}], { name: ${JSON.stringify(plan.table)} });`] : []), `const ${name} = ${raw};`] };
  }
  return {
    needs,
    lines: [
      `let ${raw} = ${read};`,
      ...(plan.table ? [`${raw} = pw.datasets.withReferences(${raw}, files[${JSON.stringify(plan.table)}], { name: ${JSON.stringify(plan.table)} });`] : []),
      order === "time"
        ? `// In acquisition order: the time stamp each file records (read as UTC).`
        : `// In file-name order (numbers in names compared as numbers), then position in the file.`,
      `const ${name}Spectrum = (i) => ${raw}.source.spectra[${raw}.sourceRows[i]];`,
      order === "time"
        ? `const ${name}Order = [...${raw}.ids.keys()].sort((a, b) => Date.parse(${name}Spectrum(a).timestamp + "Z") - Date.parse(${name}Spectrum(b).timestamp + "Z"));`
        : `const ${name}Order = [...${raw}.ids.keys()].sort((a, b) => ${name}Spectrum(a).file.localeCompare(${name}Spectrum(b).file, undefined, { numeric: true }) || ${name}Spectrum(a).index - ${name}Spectrum(b).index);`,
      `const ${name} = ${raw}.take(${name}Order);`,
    ],
  };
}

function needsLine(needs) {
  if (!needs.length) return [];
  return [`// Needs ${needs.length === 1 ? needs[0] : `these ${needs.length} files`} attached: in the workbench's script cell, Attach files…${needs.length > 1 ? ` (${needs.slice(0, 6).join(", ")}${needs.length > 6 ? ", …" : ""})` : ""}.`];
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
  const order = s.example ? "" : s.csv ? " In file order (one spectrum per row)." : ` First ${listed(s.firstIds)}, last ${s.lastId}.`;
  return `${capital(s.what)}: ${plural(s.rows, "spectrum", "spectra")} of ${s.cols} points (${axis})${refs}.${order}${s.notes?.length ? ` ${s.notes.join(" ")}` : ""}${extra} They stay on this device.`;
}

function errorText(error) {
  return error.stopped ? "Stopped." : `${error.code && !/^INVALID_FILES$/.test(error.code) ? `${error.code}: ` : ""}${error.message}`;
}

const numberOf = (id) => {
  const value = $(id).value.trim();
  return value === "" ? NaN : Number(value);
};

// ================================================================== 1. blend end point

const blend = { source: null, summary: null, result: null, live: null };

const blendChart = new SeriesChart($("blend-chart"), $("blend-readout"), () => {
  const r = blend.live ?? blend.result;
  if (!r) return null;
  const timed = r.timed;
  const x = r.blocks.map((b) => (timed ? b.time : b.last + 1));
  const endIndex = r.endPoint ? r.blocks.findIndex((b) => b.last === r.endPoint.scan) : -1;
  return {
    x,
    xLabel: timed ? "time of the block's last scan (s)" : "last scan of the block",
    yLabel: `${$("blend-log").checked ? "log₁₀ " : ""}${r.options.relative ? "% RSD" : "SD"} (${r.options.statistic})`,
    log: $("blend-log").checked,
    series: [{ y: r.blocks.map((b) => b.value), color: "series1", points: r.blocks.length <= 80 }],
    hlines: r.options.threshold ? [{ y: r.options.threshold }] : [],
    marks: [
      ...r.blocks.flatMap((b, i) => (b.gap ? [{ index: i, y: null, kind: "hollow" }] : [])),
      ...(endIndex >= 0 ? [{ index: endIndex, y: r.blocks[endIndex].value, kind: "end" }] : []),
    ],
    describe: (i) => {
      const b = r.blocks[i];
      return `Block ${i + 1}: scans ${b.first + 1}–${b.last + 1} (${r.ids[b.first]}–${r.ids[b.last]})${timed ? `, ${sig(b.time)} s` : ""}: ${b.value === null ? "invalid (a gap)" : sig(b.value, 5)}${b.below === null ? "" : b.below ? ", below the threshold" : ", not below"}.`;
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
    relative: $("blend-relative").checked,
    threshold: numberOf("blend-threshold"),
    consecutive: Math.round(numberOf("blend-consecutive")),
    maxGap: $("blend-time").value === "none" ? NaN : numberOf("blend-gap"), // the gap rule needs times
    pace: Number($("blend-pace").value),
  };
}

function blendOptionsShown(s) {
  const instrument = s && !s.csv && !s.example;
  $("blend-order").disabled = !instrument;
  $("blend-order").querySelector('option[value="time"]').disabled = instrument && !s.timed;
  if (instrument && !s.timed) $("blend-order").value = "name";
  const time = $("blend-time");
  time.querySelector('option[value="files"]').disabled = !(instrument && s.timed);
  time.querySelector('option[value="column"]').disabled = !(s?.csv && s.responseName);
  time.querySelector('option[value="column"]').textContent = s?.csv && s.responseName ? `the CSV's ${s.responseName} column (s)` : "the CSV's value column (s)";
  if (time.selectedOptions[0]?.disabled) time.value = "none";
  $("blend-gap").disabled = time.value === "none";
  $("blend-order-note").textContent = !s
    ? ""
    : s.example
      ? "The example's scans are in the order the recipe builds them."
      : s.csv
        ? "A CSV file's rows are its scans in acquisition order."
        : s.timed
          ? "Every spectrum carries the acquisition time its file records: order by it, or by file name (numbers in names compared as numbers)."
          : "These files record no acquisition time for every spectrum: they are ordered by file name (numbers in names compared as numbers), then by position in the file.";
}

async function openBlend(source) {
  blend.source = source;
  $("blend-source").textContent = "Reading…";
  try {
    const out = await runners.blend.run({ kind: "open", source, order: $("blend-order").value });
    blend.summary = out.summary;
    $("blend-source").textContent = sourceText(out.summary);
    $("blend-from").value = out.summary.axisMin;
    $("blend-to").value = out.summary.axisMax;
    blendOptionsShown(out.summary);
    if (source.example === "blend") $("blend-block").value = "5";
    blendCode();
  } catch (error) {
    blend.source = null;
    blend.summary = null;
    $("blend-source").textContent = `Not opened: ${errorText(error)}`;
  }
}

function blendRunning(on) {
  $("blend-stop").disabled = !on;
  $("blend-run").disabled = on;
  $("blend-replay").disabled = on;
}

async function runBlend(kind) {
  if (!blend.source) {
    $("blend-status").textContent = "Open scans first (or use the example).";
    return;
  }
  const job = blendJob(kind);
  blendRunning(true);
  blend.live = null;
  $("blend-status").textContent = kind === "replay" ? "Replaying: scans go one at a time through movingBlockStream…" : "Computing in the worker…";
  try {
    const live = {
      kind: "live",
      blocks: [],
      endPoint: null,
      ids: [],
      timed: job.timeSource !== "none",
      options: { blockSize: job.blockSize, statistic: job.statistic, relative: job.relative, threshold: job.threshold > 0 ? job.threshold : undefined },
    };
    const out = await runners.blend.run(job, (progress) => {
      live.ids[progress.scan] = progress.id;
      if (progress.block) {
        live.blocks.push(progress.block);
        if (progress.block.endPoint && !live.endPoint) live.endPoint = { scan: progress.block.last };
      }
      blend.live = live;
      $("blend-status").textContent = `Replay: scan ${progress.scan + 1} of ${progress.rows}${live.endPoint ? `; end point reached at scan ${live.endPoint.scan + 1}` : ""}.`;
      $("blend-result").hidden = false;
      blendChart.update();
    });
    blend.live = null;
    blend.result = out;
    showBlend(out);
    $("blend-status").textContent = `Done in a worker${out.kind === "replay" ? " (replay)" : ""}.`;
  } catch (error) {
    blend.live = null;
    $("blend-status").textContent = errorText(error);
    if (blend.result) blendChart.update();
  } finally {
    blendRunning(false);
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
  const parts = [];
  parts.push(
    `${plural(blocks.length, "block")} of ${o.blockSize} scans (${r.preprocessText}; ${r.cols} variables, ${sig(r.axis[0])}–${sig(r.axis[1])}), each the ${{ mean: "mean", pooled: "pooled (root mean variance)", max: "largest" }[o.statistic]} of the variables' ${o.relative ? "% RSDs" : "SDs"}.`,
  );
  if (o.threshold) {
    parts.push(`${below} below the threshold ${sig(o.threshold)}${unit}${gaps ? `; ${gaps} invalid (scans more than ${o.maxGap} s apart)` : ""}.`);
    parts.push(
      end
        ? `<strong>End point: scan ${end.scan + 1}</strong> (${escape(end.id ?? r.ids[end.scan])}${r.timed && Number.isFinite(end.time) ? `, ${sig(end.time)} s` : ""}): the last scan of block ${end.block + 1} (scans ${end.scan - o.blockSize + 2}–${end.scan + 1}), the ${ordinal(o.consecutive)} consecutive block strictly below ${sig(o.threshold)}${unit}.`
        : `<strong>No end point</strong>: no run of ${o.consecutive} consecutive blocks below ${sig(o.threshold)}${unit}.`,
    );
  } else parts.push("No threshold, so no end point.");
  if (r.kind === "replay") {
    const a = r.agreement;
    const ok = a.sameBlocks && a.sameEndPoint;
    parts.push(
      `Replay through movingBlockStream, one scan at a time (each preprocessed on its own): ${ok ? "the same" : "<strong>NOT the same</strong>"} ${plural(blocks.length, "block")} and end point as movingBlockSD on the whole run (largest difference ${a.maxDifference === 0 ? "0" : sig(a.maxDifference)}; stream end point ${r.endPoint ? `scan ${r.endPoint.scan + 1}` : "none"}).`,
    );
  }
  $("blend-text").innerHTML = parts.join(" ");
  const table = $("blend-table");
  const head = `<thead><tr><th>Block</th><th>Scans</th><th>Ids</th>${r.timed ? "<th>Time (s)</th>" : ""}<th>Value</th><th>Below</th><th>Gap</th></tr></thead>`;
  const rows = blocks
    .map(
      (b, k) =>
        `<tr${end && b.last === end.scan ? ' class="selected"' : ""}><td>${k + 1}</td><td>${b.first + 1}–${b.last + 1}</td><td>${escape(r.ids[b.first])}–${escape(r.ids[b.last])}</td>${r.timed ? `<td>${sig(b.time)}</td>` : ""}<td>${b.value === null ? "–" : sig(b.value, 5)}</td><td>${b.below === null ? "–" : b.below ? "yes" : "no"}</td><td>${b.gap ? "yes" : ""}</td></tr>`,
    )
    .join("");
  table.innerHTML = `${head}<tbody>${rows}</tbody>`;
  blendChart.update();
  blendCode();
}

function escape(text) {
  return String(text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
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
  const { needs, lines } = sourceCode(blend.summary.plan, "scans", job.order);
  const steps = stepsCode(job.preprocess);
  const pre = job.preprocess !== "none";
  const timed = job.timeSource !== "none";
  const gap = timed && job.maxGap > 0;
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
              ? `const time = Array.from(raw.y); // the CSV's value column, seconds`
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
for (const id of ["blend-order", "blend-pre", "blend-from", "blend-to", "blend-block", "blend-stat", "blend-relative", "blend-threshold", "blend-consecutive", "blend-gap"]) $(id).addEventListener("change", blendCode);
$("blend-download").addEventListener("click", () => {
  const r = blend.result;
  if (!r) return;
  download(`patworks-blend-${slug(r.summary.what)}-b${r.options.blockSize}-${r.options.statistic}${r.options.relative ? "-rsd" : ""}-${slug(r.preprocess)}.csv`, blendCsv());
});
wireCopy("blend-copy", "blend-code");

// ================================================================== 2. prediction control chart

const chartState = { sequence: null, seqSummary: null, analysis: null, calFiles: null, calibration: null, result: null };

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
  const parts = [];
  if (kind === "analysis") {
    parts.push(chartState.analysis ? `Analysis: ${chartState.analysis.name}.` : "Pick a file from Save analysis in the workbench.");
    parts.push(chartState.calFiles?.length ? `Spectra: ${listed(chartState.calFiles.map((f) => f.name).slice(0, 4))}${chartState.calFiles.length > 4 ? ", …" : ""}.` : "An analysis of beer needs nothing else; for other spectra pick the same files it was made from.");
  } else if (kind === "spectra") {
    parts.push(chartState.calFiles?.length ? `Spectra: ${listed(chartState.calFiles.map((f) => f.name).slice(0, 4))}${chartState.calFiles.length > 4 ? ", …" : ""}.` : "Pick one CSV with a reference column, or instrument files with one reference table. Calibration rows only (a role column may mark test rows, which are left out).");
  }
  $("cal-source-status").textContent = parts.join(" ");
}

function modelWords(c) {
  const s = c.settings;
  const comp = s.model === "pcr" ? `${plural(s.lv, "principal component")}` : `${plural(s.lv, "latent variable")}`;
  return `${s.model === "pcr" ? "PCR" : "PLS"}, ${comp}${s.auto ? " (lowest RMSECV)" : ""}, ${c.preprocessText}, ${sig(c.axis[0])}–${sig(c.axis[1])}${c.axisUnit ? ` ${c.axisUnit}` : ""}${s.excludedRanges?.length ? `, without ${s.excludedRanges.length} variable range${s.excludedRanges.length > 1 ? "s" : ""}` : ""}`;
}

function calibrationText(c) {
  const unit = c.responseUnit ? ` ${c.responseUnit}` : "";
  const cv = { venetian: "venetian blinds", contiguous: "contiguous blocks", kfold: "shuffled k-fold", loo: "leave-one-out" }[c.settings.cvMethod];
  const parts = [
    `<strong>${escape(capital(modelWords(c)))}</strong> on ${c.rows} calibration rows of ${escape(c.studyName ?? "the study")}${c.settings.excluded?.length ? ` (${c.settings.excluded.length} excluded as in the analysis)` : ""}.`,
    `RMSECV ${fixed(c.rmsecv, 4)}${unit} (${cv}${c.settings.cvMethod === "loo" ? "" : `, ${c.numFolds} folds`}); SD of the cross-validated residuals ${fixed(c.residualSd, 4)}${unit}: the charts' reference.`,
  ];
  const r = c.reproduction;
  if (r) {
    parts.push(
      r.comparable
        ? r.maxDifference <= 1e-9
          ? `Reproduces ${escape(c.analysisName)}: every saved cross-validated prediction agrees (largest difference ${r.maxDifference === 0 ? "0" : r.maxDifference.toExponential(1)}).`
          : `<strong>Differs from ${escape(c.analysisName)}</strong>: the saved cross-validated predictions differ by up to ${sig(r.maxDifference)} (another build or settings this view cannot represent).`
        : `${escape(c.analysisName)} holds ${r.savedRows} cross-validated predictions for ${r.rows} rows here; not compared.`,
    );
  }
  if (c.warnings?.length) parts.push(escape(c.warnings.join(" ")));
  return parts.join(" ");
}

async function fitCalibration() {
  $("cal-text").textContent = "Fitting in the worker…";
  $("chart-stop").disabled = false;
  try {
    const out = await runners.chart.run({ kind: "calibration", calibration: calibrationSpec() });
    chartState.calibration = out.calibration;
    $("cal-text").innerHTML = calibrationText(out.calibration);
    chartCode();
    return out.calibration;
  } catch (error) {
    chartState.calibration = null;
    $("cal-text").textContent = `Not fitted: ${errorText(error)}`;
    return null;
  } finally {
    $("chart-stop").disabled = true;
  }
}

async function openSequence(source) {
  chartState.sequence = source;
  $("seq-source").textContent = "Reading…";
  try {
    const out = await runners.chart.run({ kind: "open", source, order: $("seq-order").value });
    chartState.seqSummary = out.summary;
    const s = out.summary;
    $("seq-order").disabled = s.csv || Boolean(s.example);
    $("seq-order").querySelector('option[value="time"]').disabled = !s.timed;
    if (!s.timed && !s.csv && !s.example) $("seq-order").value = "name";
    $("seq-source").textContent = sourceText(s, s.references ? " Residuals (prediction − reference) are charted." : " Without references, the predictions' deviation from the target is charted.");
    chartCode();
  } catch (error) {
    chartState.sequence = null;
    chartState.seqSummary = null;
    $("seq-source").textContent = `Not opened: ${errorText(error)}`;
  }
}

function chartJob() {
  return {
    kind: "chart",
    calibration: calibrationSpec(),
    sequence: chartState.sequence,
    order: $("seq-order").value,
    lambda: numberOf("chart-lambda"),
    limitMultiplier: numberOf("chart-limit"),
    allowance: numberOf("chart-k"),
    decisionInterval: numberOf("chart-h"),
    confidence: Number($("chart-confidence").value),
    target: numberOf("chart-target"),
  };
}

async function runChart() {
  if (!chartState.sequence) {
    $("chart-status").textContent = "Open a sequence first (or use an example).";
    return;
  }
  $("chart-run").disabled = true;
  $("chart-stop").disabled = false;
  $("chart-status").textContent = "Computing in the worker…";
  try {
    const out = await runners.chart.run(chartJob());
    chartState.result = out;
    chartState.calibration = out.calibration;
    $("cal-text").innerHTML = calibrationText(out.calibration);
    showChart(out);
    $("chart-status").textContent = "Done in a worker.";
  } catch (error) {
    $("chart-status").textContent = errorText(error);
  } finally {
    $("chart-run").disabled = false;
    $("chart-stop").disabled = true;
  }
}

const firstIndex = (flags) => flags.findIndex(Boolean);

function chartSummary(r) {
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const ewma = firstIndex(c.ewmaAlarm);
  const cusum = firstIndex(c.cusumAlarm);
  const t2 = r.diagnostics.t2Ratio.map((v) => v !== null && v > 1);
  const q = r.diagnostics.qRatio.map((v) => v !== null && v > 1);
  const at = (i) => (i < 0 ? "none" : `check ${i + 1} (${escape(r.ids[i])})`);
  const count = (flags) => flags.filter(Boolean).length;
  const what = r.withReferences ? `residuals (prediction − reference)` : `predictions' deviation from the target ${sig(r.target)}${unit}`;
  return [
    `${plural(r.ids.length, "check")}; charted: the ${what}.`,
    `First EWMA alarm: <strong class="alarm">${at(ewma)}</strong> (${count(c.ewmaAlarm)} checks beyond the limits). First CUSUM alarm: <strong class="alarm">${at(cusum)}</strong> (${count(c.cusumAlarm)}).`,
    `T² beyond its limit: ${count(t2)} (first ${at(firstIndex(t2))}); Q beyond its limit: ${count(q)} (first ${at(firstIndex(q))}).`,
    `The streaming chart, one check at a time, gives ${r.stream.same ? "the same" : "<strong>NOT the same</strong>"} values and alarms (largest difference ${r.stream.maxDifference === 0 ? "0" : sig(r.stream.maxDifference)}).`,
  ].join(" ");
}

function showChart(r) {
  $("chart-result").hidden = false;
  $("chart-text").innerHTML = chartSummary(r);
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const conf = `${Math.round(r.diagnostics.confidence * 100)} %`;
  const L = r.diagnostics.limits;
  const items = [
    `<strong>EWMA and CUSUM</strong>: reference distribution = the ${r.calibration.rows} cross-validated residuals of the calibration rows (target 0, SD ${sig(c.referenceScale, 5)}${unit}). EWMA limits ±${c.options.limitMultiplier} SDs of the EWMA, with its exact start-up variance (λ ${c.options.lambda}); CUSUM in those SDs, k ${c.options.allowance}, alarm beyond ±${c.options.decisionInterval}. An alarm does not reset the chart.`,
    r.withReferences
      ? `Each check charts its residual, prediction − reference; a check without a reference pauses the chart.`
      : `Without references each check charts prediction − target (${sig(r.target)}${unit}${Number.isFinite(numberOf("chart-target")) ? "" : ", the mean of the calibration references"}), on the same scale: real process changes move predictions too, so set the target to the process set point.`,
    `<strong>T²</strong>: Hotelling T² over the model's ${r.calibration.settings.lv} components; limit for a <em>new</em> sample at ${conf}, A(N² − 1)/(N(N − A)) F⁻¹(c; A, N − A) with N = ${r.calibration.rows} calibration rows: ${sig(L.t2, 5)}.`,
    `<strong>Q</strong>: squared residual of the preprocessed spectrum off the model; limit at ${conf} by Jackson &amp; Mudholkar from the calibration residuals: ${sig(L.q, 5)}${Number.isFinite(L.qChiSquare) ? ` (Box's χ² ${sig(L.qChiSquare, 5)}, calibration percentile ${sig(L.qPercentile, 5)}, not used for the flags)` : ""}.`,
  ];
  $("chart-limits").innerHTML = items.map((t) => `<li>${t}</li>`).join("");
  $("chart-ref-key").hidden = !r.withReferences;
  $("chart-target-key").hidden = r.withReferences;
  $("chart-ewma-title").textContent = r.withReferences ? `EWMA of the residuals (${r.calibration.responseUnit || "response units"})` : `EWMA of prediction − target (${r.calibration.responseUnit || "response units"})`;
  for (const chart of chartCharts) chart.update();
  chartCode();
}

const checkModel = (build) => () => {
  const r = chartState.result;
  if (!r) return null;
  const x = r.ids.map((_, i) => i + 1);
  return { x, xLabel: "check", ...build(r), describe: (i) => describeCheck(r, i) };
};

function describeCheck(r, i) {
  const c = r.chart;
  const unit = r.calibration.responseUnit ? ` ${r.calibration.responseUnit}` : "";
  const d = r.diagnostics;
  return (
    `Check ${i + 1} (${r.ids[i]}): prediction ${sig(r.predictions[i], 5)}${unit}` +
    `${r.withReferences ? `, reference ${r.references[i] === null ? "–" : sig(r.references[i], 5)}` : ""}; ` +
    `EWMA ${sig(c.ewma[i], 4)} (limits ${sig(c.lowerLimit[i], 4)} to ${sig(c.upperLimit[i], 4)})${c.ewmaAlarm[i] ? ", ALARM" : ""}; ` +
    `CUSUM ${sig(c.cusumPositive[i], 3)} / ${sig(c.cusumNegative[i], 3)}${c.cusumAlarm[i] ? ", ALARM" : ""}; ` +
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
      series: [{ y: r.predictions, color: "series1", points: true }, ...(r.withReferences ? [{ y: r.references, color: "series3", pointsOnly: true }] : [])],
      hlines: r.withReferences ? [] : [{ y: r.target }],
    })),
  ),
  new SeriesChart(
    $("chart-ewma"),
    $("chart-readout"),
    checkModel((r) => ({
      yLabel: r.withReferences ? "EWMA of residuals" : "EWMA of prediction − target",
      series: [
        { y: r.chart.ewma, color: "series1", points: true },
        { y: r.chart.upperLimit, color: "ink2", dash: true, width: 1.25 },
        { y: r.chart.lowerLimit, color: "ink2", dash: true, width: 1.25 },
      ],
      hlines: [],
      marks: alarmMarks(r.chart.ewmaAlarm, r.chart.ewma),
    })),
  ),
  new SeriesChart(
    $("chart-cusum"),
    $("chart-readout"),
    checkModel((r) => ({
      yLabel: "CUSUM (reference SDs)",
      series: [
        { y: r.chart.cusumPositive, color: "series1" },
        { y: r.chart.cusumNegative, color: "series2" },
      ],
      hlines: [{ y: r.chart.options.decisionInterval }, { y: -r.chart.options.decisionInterval }],
      marks: r.chart.cusumAlarm.flatMap((a, i) => (a ? [{ index: i, y: Math.abs(r.chart.cusumPositive[i]) >= Math.abs(r.chart.cusumNegative[i]) ? r.chart.cusumPositive[i] : r.chart.cusumNegative[i], kind: "alarm" }] : [])),
    })),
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
        return (t ?? 0) > 1 || (q ?? 0) > 1 ? [{ index: i, y: Math.max(t ?? 0, q ?? 0), kind: "alarm" }] : [];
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
}

function chartCsv() {
  const r = chartState.result;
  const c = r.chart;
  const d = r.diagnostics;
  const L = d.limits;
  const header = [
    "check", "id", "predicted", "reference", "charted_value", "charted", "ewma", "ewma_lower_limit", "ewma_upper_limit", "ewma_alarm",
    "cusum_positive", "cusum_negative", "cusum_decision_interval", "cusum_alarm", "t2", "t2_limit_new_sample", "t2_beyond", "q", "q_limit_jackson_mudholkar", "q_beyond",
    "reference_scale_cv_residual_sd", "target",
  ];
  const lines = [header.join(",")];
  r.ids.forEach((id, i) => {
    lines.push(
      [
        i + 1, csvCell(id), num(r.predictions[i]), num(r.references[i]), num(r.values[i]), r.withReferences ? "residual" : "prediction minus target",
        num(c.ewma[i]), num(c.lowerLimit[i]), num(c.upperLimit[i]), flag(c.ewmaAlarm[i]),
        num(c.cusumPositive[i]), num(c.cusumNegative[i]), num(c.options.decisionInterval), flag(c.cusumAlarm[i]),
        num(d.t2[i]), num(L.t2), d.t2Ratio[i] === null ? "" : flag(d.t2Ratio[i] > 1), num(d.q[i]), num(L.q), d.qRatio[i] === null ? "" : flag(d.qRatio[i] > 1),
        num(c.referenceScale), num(r.withReferences ? 0 : r.target),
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
  const model = s.model === "pcr" ? `pw.pcr({ components: ${lv}, scale: false, fitIntercept: true })` : `pw.pls({ components: ${lv}, scale: false })`;
  const cv = s.cvMethod === "loo" ? `{ method: "loo" }` : s.cvMethod === "kfold" ? `{ method: "kfold", folds: ${s.folds}, seed: ${s.seed} }` : `{ method: "${s.cvMethod}", folds: ${s.folds}, blockSize: 1 }`;
  const study = spec.source === "beer" || (spec.source === "analysis" && !c?.plan) ? { lines: [`const study = await pw.datasets.load("beer");`], needs: [] } : sourceCode(c?.plan, "study", "none");
  const seq = chartState.seqSummary ? sourceCode(chartState.seqSummary.plan, "sequence", $("seq-order").value) : null;
  const job = chartJob();
  const excluded = s.excluded ?? [];
  const lines = [
    `// Prediction control chart, as the Monitoring view computes it.`,
    ...needsLine([...study.needs, ...(seq?.needs ?? [])]),
    `const pw = await import("./patworks.js");`,
    `await pw.load();`,
    `// 1) The calibration${c?.analysisName ? ` of ${c.analysisName}` : ""}.`,
    ...(study.lines ?? []),
    `const data = study.window(${s.from}, ${s.to});`,
    excluded.length
      ? `const excluded = ${JSON.stringify(excluded)};\nconst cal = data.role("calibration").select(data.role("calibration").ids.filter((id) => !excluded.includes(id)));`
      : `const cal = data.role("calibration");`,
    `const template = pw.pipeline(${[...calls.map(callCode), model].join(", ")});`,
    `const cv = await pw.crossValidate(template, cal, ${cv});`,
    `const fitted = await template.fit(cal);`,
    `// Reference distribution: the cross-validated residuals of the calibration rows.`,
    `const reference = Array.from(cv.predictions.values, (p, i) => p - cal.y[i]);`,
    `const chart = pw.residualControlChart({ lambda: ${job.lambda}, limitMultiplier: ${job.limitMultiplier}, allowance: ${job.allowance}, decisionInterval: ${job.decisionInterval} }).fit(reference, { target: 0 });`,
    `print(\`RMSECV \${cv.rmse.toFixed(4)}; reference SD \${chart.referenceScale[0].toFixed(4)}\`);`,
  ];
  if (seq) {
    const withRefs = chartState.seqSummary.references > 0;
    lines.push(
      `// 2) The sequence, in acquisition order, on the calibration's window.`,
      ...seq.lines,
      `const seq = sequence.window(${s.from}, ${s.to});`,
      `const predicted = Array.from((await fitted.predict(seq)).values);`,
      withRefs
        ? `const charted = predicted.map((p, i) => (Number.isFinite(seq.y[i]) ? p - seq.y[i] : null)); // residuals`
        : `const target = ${Number.isFinite(job.target) ? job.target : "cal.y.reduce((t, v) => t + v, 0) / cal.rows"}; // ${Number.isFinite(job.target) ? "the target" : "the mean of the calibration references"}\nconst charted = predicted.map((p) => p - target);`,
      `const out = chart.update(charted);`,
      `print(\`first EWMA alarm at check \${out.ewmaAlarm.findIndex((a) => a[0]) + 1}, first CUSUM alarm at check \${out.cusumAlarm.findIndex((a) => a[0]) + 1} (0 = none)\`);`,
      `// T² and Q of the new spectra against the model's limits for new samples.`,
      `const d = await fitted.diagnostics(seq, { confidence: ${job.confidence} });`,
      `print(\`T² limit \${d.limits.t2.toFixed(3)}, Q limit \${d.limits.q.toExponential(3)}; beyond: \${d.rows.filter((r) => r.beyond).map((r) => r.id).join(", ") || "none"}\`);`,
      `plot.line({ x: out.row.map((r) => r + 1), ys: [out.ewma, out.upperLimit, out.lowerLimit].map((g) => g.map((v) => v[0])), names: ["EWMA", "UCL", "LCL"], xLabel: "check", yLabel: "EWMA", title: "EWMA" });`,
    );
  } else lines.push(`// 2) Open a sequence to chart it.`);
  setCode("chart-code", lines.join("\n"));
}

$("cal-source").addEventListener("change", () => {
  // The spectra of one source are not those of another.
  chartState.calibration = null;
  chartState.calFiles = null;
  calSourceShown();
  chartCode();
});
$("cal-analysis").addEventListener("change", (event) => {
  chartState.analysis = event.target.files[0] ?? null;
  event.target.value = "";
  chartState.calibration = null;
  calSourceShown();
  if (chartState.analysis) fitCalibration();
});
$("cal-files").addEventListener("change", (event) => {
  chartState.calFiles = [...event.target.files];
  event.target.value = "";
  chartState.calibration = null;
  calSourceShown();
  if ($("cal-source").value === "spectra" || chartState.analysis) fitCalibration();
});
for (const id of ["cal-pre", "cal-from", "cal-to", "cal-model", "cal-lv", "cal-cv", "cal-folds"]) {
  $(id).addEventListener("change", () => {
    chartState.calibration = null;
    $("cal-text").textContent = "Settings changed: fit the calibration again (Chart the sequence also fits it).";
    chartCode();
  });
}
$("cal-fit").addEventListener("click", fitCalibration);
$("seq-files").addEventListener("change", (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  if (files.length) openSequence({ files });
});
$("seq-example-drift").addEventListener("click", () => openSequence({ example: "drift" }));
$("seq-example-band").addEventListener("click", () => openSequence({ example: "band" }));
for (const id of ["seq-order", "chart-lambda", "chart-limit", "chart-k", "chart-h", "chart-confidence", "chart-target"]) $(id).addEventListener("change", chartCode);
$("chart-run").addEventListener("click", runChart);
$("chart-stop").addEventListener("click", () => runners.chart.stop());
$("chart-download").addEventListener("click", () => {
  const r = chartState.result;
  if (!r) return;
  download(`patworks-control-chart-${slug(r.sequence.what)}-${r.calibration.settings.model}-${r.calibration.settings.lv}${r.calibration.settings.model === "pcr" ? "pc" : "lv"}-lambda${r.chart.options.lambda}.csv`, chartCsv());
});
wireCopy("chart-copy", "chart-code");

// ================================================================== 3. batch monitor

const batchState = { reference: null, batch: null, refSummary: null, batchSummary: null, result: null };

async function openBatch(part, source) {
  batchState[part] = source;
  $("batch-source").textContent = "Reading…";
  try {
    const out = await runners.batch.run({ kind: "open", source });
    batchState[part === "reference" ? "refSummary" : "batchSummary"] = out.summary;
    if (part === "reference" || !Number.isFinite(numberOf("batch-from"))) {
      $("batch-from").value = out.summary.axisMin;
      $("batch-to").value = out.summary.axisMax;
    }
  } catch (error) {
    batchState[part] = null;
    batchState[part === "reference" ? "refSummary" : "batchSummary"] = null;
    $("batch-source").textContent = `Not opened: ${errorText(error)}`;
    return;
  }
  batchSourceText();
  batchCode();
}

function batchSourceText() {
  const r = batchState.refSummary;
  const b = batchState.batchSummary;
  $("batch-source").textContent = [r ? `Reference: ${sourceText(r).replace(/ They stay on this device\.$/, "")}` : "No reference spectra yet.", b ? `New batch: ${sourceText(b).replace(/ They stay on this device\.$/, "")}` : "No new batch yet.", r || b ? "They stay on this device." : ""].join(" ");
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

async function runBatch() {
  if (!batchState.reference || !batchState.batch) {
    $("batch-status").textContent = "Open the reference spectra and a new batch first (or use the example).";
    return;
  }
  $("batch-run").disabled = true;
  $("batch-stop").disabled = false;
  $("batch-status").textContent = "Computing in the worker…";
  try {
    const out = await runners.batch.run(batchJob());
    batchState.result = out;
    showBatch(out);
    $("batch-status").textContent = "Done in a worker.";
  } catch (error) {
    $("batch-status").textContent = errorText(error);
  } finally {
    $("batch-run").disabled = false;
    $("batch-stop").disabled = true;
  }
}

function showBatch(r) {
  $("batch-result").hidden = false;
  const conf = `${Math.round(r.options.confidence * 100)} %`;
  const qBeyond = r.qExceeded.filter(Boolean).length;
  const tBeyond = r.t2Exceeded.filter(Boolean).length;
  const psiFlagged = r.psi.filter((v) => v !== null && v > r.options.psiThreshold).length;
  const shifted = r.standardizedMeanShift.filter((v) => v !== null && Math.abs(v) > r.options.meanShiftThreshold).length;
  const method = r.options.limitMethod === "crossvalidated" ? `cross-validated: the ⌈c(n + 1)⌉-th smallest held-out distance of the ${r.numSamples} reference rows (${r.thresholdMethod ?? "held out"})` : `resubstitution: the ⌈cn⌉-th in-sample distance of the ${r.numSamples} reference rows`;
  $("batch-text").innerHTML = [
    `PCA of the ${r.numSamples} reference spectra (${escape(r.preprocessText)}, then standardised), ${plural(r.numComponents, "component")}. Limits at ${conf}, ${method}: Q ${sig(r.qLimit, 5)}, T² ${r.definedT2 ? sig(r.t2Limit, 5) : "undefined"}.`,
    `New batch, ${plural(r.ids.length, "spectrum", "spectra")}: <strong class="alarm">${qBeyond}</strong> beyond the Q limit, <strong class="alarm">${tBeyond}</strong> beyond the T² limit.`,
    `Per variable: ${psiFlagged} of ${r.psi.length} with PSI above ${r.options.psiThreshold}, ${shifted} with a mean shift beyond ±${r.options.meanShiftThreshold} reference SDs. Batch flags: PSI <strong>${r.psiFlag ? "raised" : "not raised"}</strong>, mean shift <strong>${r.meanShiftFlag ? "raised" : "not raised"}</strong>.`,
    `The streaming monitor, one spectrum at a time, gives ${r.stream.same ? "the same" : "<strong>NOT the same</strong>"} Q, T², flags and PSI (largest difference ${r.stream.maxDifference === 0 ? "0" : sig(r.stream.maxDifference)}).`,
    ...(r.warnings?.length ? [escape(r.warnings.join(" "))] : []),
  ].join(" ");
  for (const chart of batchCharts) chart.update();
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
      marks: [],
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
$("batch-example").addEventListener("click", async () => {
  await openBatch("reference", { example: "beer-calibration" });
  await openBatch("batch", { example: "beer-test" });
});
for (const id of ["batch-pre", "batch-from", "batch-to", "batch-components", "batch-confidence", "batch-limits", "batch-bins", "batch-psi", "batch-shift"]) $(id).addEventListener("change", batchCode);
$("batch-run").addEventListener("click", runBatch);
$("batch-stop").addEventListener("click", () => runners.batch.stop());
$("batch-download").addEventListener("click", () => batchState.result && download(`patworks-batch-monitor-spectra-${slug(batchState.result.batch.what)}.csv`, batchCsv()));
$("batch-download-vars").addEventListener("click", () => batchState.result && download(`patworks-batch-monitor-variables-${slug(batchState.result.batch.what)}.csv`, batchVarsCsv()));
wireCopy("batch-copy", "batch-code");

// ================================================================== offline

/** The service worker protocol (sw.js PROTOCOL) whose copy holds every file of this view. */
const OFFLINE_PROTOCOL = 6;

async function registerOffline() {
  const status = $("offline-status");
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  const time = (iso) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  let refreshAsked = false;
  navigator.serviceWorker.addEventListener("message", ({ data, source }) => {
    if (data?.type === "refreshed") status.textContent = `Offline copy of this build saved in this browser, ${time(data.at)}.`;
    else if (data?.type === "refresh-failed") status.textContent = `The offline copy could not be updated (${data.message}); the previous one, if any, is kept.`;
    else if (data?.type === "status") {
      status.textContent = data.missing?.length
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
$("blend-order").disabled = true;
calSourceShown();
blendCode();
chartCode();
batchCode();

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
runners.blend.start();
runners.blend.ready.then(
  () => ($("engine").textContent = "WebAssembly engine ready; computations run in workers on this device."),
  (error) => {
    $("engine").textContent = "Not running";
    const box = $("error");
    box.textContent = `The engine could not start: ${error.message}`;
    box.hidden = false;
  },
);
registerOffline();

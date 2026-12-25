// The page's "Sample diagnostics" card: the influence plot (leverage
// against studentized residual, Cook's distance marked) and the per-sample
// table (leverage, studentized residual, Cook's distance, T², Q, DModX and
// which limits each sample exceeds) of the model on screen.
//
// Every number comes from patworks.js (fitted.sampleDiagnostics() and
// fitted.diagnostics(), sample-diagnostics.js), computed in
// diagnostics-worker.js only while the card is open, again when the model
// changes; answers that newer settings overtook are dropped. Selecting and
// excluding go through the page's own select() and excludeSample() (the
// host below), so the curation log and blind mode work as everywhere else.
//
// host: {
//   result()              the result on screen (identity changes with every fit), or null
//   hidden()              true while test outcomes are hidden (blind, or an outdated page)
//   studyKey(), dataset() the study, as a patworks.js Dataset
//   ids()                 { cal: [...], test: [...] } in study order
//   request()             { from, to, steps, modelIds, excludedIds, testIds } of the model on screen
//   modelText()           the model in words
//   noun(plural)          "beer" / "beers"
//   isExcluded(set, i), selected(), select(item), hover(), setHover(item), showTip(...), clearHover()
//   excludeSample(index, reason), restoreSample(id), curated(id) (excluded now, by the curation log),
//   curationStatus() (what the curation last said)
//   csv: { cell, num, flag, beyondFlag, text }, exportName(kind), download(name, text, type)
//   register(chart)       adds the chart to the page's linked charts
// }

import { plainWords } from "./analysis.js";
import { greatest } from "./fit-core.js";
import { Chart, marker, padded } from "./plot.js";
import { computeSampleDiagnostics } from "./sample-diagnostics.js";
import * as pw from "./patworks.js";
import { whenReleased } from "./press.js";

const CONFIDENCE = 0.95;
// A request overtaken by newer settings that is still running after this
// long is stopped by restarting the worker (on beer every request takes a
// few milliseconds; on a large study the conditional diagnostics take seconds).
const RESTART_MS = 1500;
// A worker that has not loaded the engine (with its extras) by then is given
// up, and the card computes on the page.
const READY_MS = 20000;
const ARCHETYPES = {
  inlier: "inlier",
  "good-leverage": "good leverage",
  "spectral-residual": "spectral residual",
  "influential-assay-suspect": "influential, assay suspect",
  "not-assessed": "not assessed",
};

const $ = (id) => document.getElementById(id);
const finite = Number.isFinite;
const fixed = (value, digits = 3) => (finite(value) ? value.toFixed(digits) : "–");
const signed = (value, digits = 2) => (finite(value) ? (value >= 0 ? "+" : "−") + Math.abs(value).toFixed(digits) : "–");
const precise = (value, digits = 3) => (finite(value) ? value.toPrecision(digits) : "–");
const beyond = (value, limit) => finite(value) && finite(limit) && value > limit;

export function attachDiagnosticsCard(host) {
  const panel = $("diagnostics-panel");
  const status = $("diagnostics-status");
  const table = $("table-diagnostics");

  // ---------------------------------------------------------------- computing

  let worker = null; // null: not started; false: none (compute on the page)
  let workerReady = false; // the worker loaded patworks.js and the engine's extras
  let readyTimer = null;
  let sent = null; // { dataset, hidden }: the study the worker holds
  let workerKey = "";
  let keys = 0;
  let seq = 0;
  let restarts = 0;
  let onPage = 0; // computations running on the page, and the most at once (for checks)
  let mostOnPage = 0;
  const drawnSeqs = []; // requests whose answers were drawn (for checks)
  let running = null; // { seq, inWorker, timer }
  let wanted = null; // { result, hidden, seq, request }: the newest request
  let shown = null; // { result, hidden, dataset, out, where, seq, request }: the numbers drawn
  let failure = null; // { result, hidden, message }
  let computedOn = null;

  /** The study as sent for computing: while hidden, the test references are NaN (they never leave the page). */
  function studyFor(hidden) {
    const dataset = host.dataset();
    if (!hidden) return dataset;
    const test = new Set(host.ids().test);
    return new pw.Dataset({ ...dataset, y: dataset.y.map((v, i) => (test.has(dataset.ids[i]) ? NaN : v)) });
  }

  function startWorker() {
    try {
      worker = new Worker(new URL("diagnostics-worker.js", import.meta.url), { type: "module" });
    } catch {
      worker = false;
      return;
    }
    workerReady = false;
    sent = null;
    // A worker that does not load the engine in time is given up for the page.
    readyTimer = setTimeout(() => giveUpWorker(), READY_MS);
    worker.onmessage = ({ data }) => {
      if (data?.type === "ready") {
        clearTimeout(readyTimer);
        workerReady = true;
        dispatch();
      } else if (data?.type === "load-failed") giveUpWorker();
      else answered(data, "worker");
    };
    worker.onerror = (event) => {
      // The worker could not start (or died): compute on the page from now on.
      event.preventDefault?.();
      giveUpWorker();
    };
  }

  /** No worker from now on: the same calls on the page. */
  function giveUpWorker() {
    clearTimeout(readyTimer);
    if (worker) worker.terminate();
    worker = false;
    workerReady = false;
    if (running?.inWorker) {
      clearTimeout(running.timer);
      running = null;
    }
    dispatch();
  }

  /** Stop the worker (an overtaken request runs long, or the card closed); a new one starts when needed. */
  function stopWorker() {
    clearTimeout(readyTimer);
    if (worker) worker.terminate();
    if (worker) worker = null;
    workerReady = false;
    if (running?.inWorker) {
      clearTimeout(running.timer);
      running = null;
    }
  }

  function restartWorker() {
    restarts++;
    stopWorker();
    dispatch();
  }

  /** The request the card needs now, if it differs from what is drawn or asked for. */
  function want() {
    const result = host.result();
    if (!result || !panel.open) return;
    const hidden = host.hidden();
    if (shown?.result === result && shown.hidden === hidden) return;
    if (wanted?.result === result && wanted.hidden === hidden) return;
    if (failure?.result === result && failure.hidden === hidden) return;
    const request = host.request();
    // While blind the test references are withheld (the study sent has none, and the rows are named here too).
    request.blankIds = hidden ? request.testIds.slice() : [];
    request.confidence = CONFIDENCE;
    // TEST ONLY (tools/check_page.mjs): a slow computation, to exercise overtaken
    // requests. Nothing in the page sets this global; only the browser console
    // (or a test) can. Unset, the request carries nothing and nothing waits.
    const testDelay = globalThis.__patworksTestOnlyDiagnosticsDelayMs;
    if (typeof testDelay === "number" && testDelay > 0) request.testDelayMs = testDelay;
    wanted = { result, hidden, seq: ++seq, request };
    failure = null;
    refreshBusy();
    showStatus();
    dispatch();
  }

  function dispatch() {
    if (!wanted || (shown && shown.seq === wanted.seq)) return;
    // Asked for a model that is no longer on screen (the card was closed since): forget it.
    if (wanted.result !== host.result() || wanted.hidden !== host.hidden() || !panel.open) {
      wanted = null;
      refreshBusy();
      return;
    }
    if (running) {
      // Overtaken: a worker running long is stopped; on the page the running
      // computation cannot be stopped, so the newest request waits for it.
      if (running.seq !== wanted.seq && running.inWorker && !running.timer) running.timer = setTimeout(restartWorker, RESTART_MS);
      return;
    }
    const job = wanted;
    if (worker === null) startWorker();
    if (worker) {
      if (!workerReady) return; // dispatched again once it is ready
      const dataset = host.dataset();
      if (sent?.dataset !== dataset || sent.hidden !== job.hidden) {
        workerKey = `${host.studyKey()}#${++keys}`;
        worker.postMessage({ type: "study", key: workerKey, fields: { ...studyFor(job.hidden) } });
        sent = { dataset, hidden: job.hidden };
      }
      running = { seq: job.seq, inWorker: true, timer: null };
      worker.postMessage({ type: "compute", key: workerKey, seq: job.seq, request: job.request });
      return;
    }
    // No worker: the same calls on the page, one at a time.
    running = { seq: job.seq, inWorker: false, timer: null };
    onPage++;
    mostOnPage = Math.max(mostOnPage, onPage);
    const dataset = studyFor(job.hidden);
    // TEST ONLY: the delay of __patworksTestOnlyDiagnosticsDelayMs (see want()), without blocking the page.
    const delayed = job.request.testDelayMs ? new Promise((resolve) => setTimeout(resolve, job.request.testDelayMs)) : Promise.resolve();
    delayed
      .then(() => computeSampleDiagnostics(pw, dataset, job.request))
      .then(
        (out) => ({ type: "result", seq: job.seq, out }),
        (error) => ({ type: "error", seq: job.seq, message: error?.message ?? String(error) }),
      )
      .then((answer) => {
        onPage--;
        answered(answer, "page");
      });
  }

  function answered(data, where) {
    if (!running || data?.seq !== running.seq) return;
    clearTimeout(running.timer); // (the worker is done: not stopped while its answer waits for the end of a press)
    whenReleased(() => taken(data, where));
  }

  function taken(data, where) {
    if (!running || data.seq !== running.seq) return;
    clearTimeout(running.timer);
    running = null;
    if (wanted && data.seq === wanted.seq && (wanted.result !== host.result() || wanted.hidden !== host.hidden())) wanted = null;
    else if (wanted && data.seq === wanted.seq) {
      if (data.type === "result") {
        shown = { result: wanted.result, hidden: wanted.hidden, dataset: host.dataset(), out: data.out, where, seq: wanted.seq, request: wanted.request };
        computedOn = where;
        drawnSeqs.push(wanted.seq);
        index();
        draw();
      } else {
        failure = { result: wanted.result, hidden: wanted.hidden, message: plainWords(data.message) };
        wanted = null;
        draw();
      }
    }
    refreshBusy();
    dispatch();
  }

  /** Fresh: the numbers drawn belong to the model on screen and the blind state. */
  const fresh = () => Boolean(shown && shown.result === host.result() && shown.hidden === host.hidden());
  const busy = () => Boolean(panel.open && host.result() && !fresh() && !(failure?.result === host.result() && failure.hidden === host.hidden()));
  function refreshBusy() {
    if (busy()) document.body.dataset.diagnosticsBusy = "1";
    else delete document.body.dataset.diagnosticsBusy;
    panel.querySelector(".diagnostics-body")?.setAttribute("aria-busy", String(busy()));
  }

  // ---------------------------------------------------------------- rows

  // The rows drawn, with where each sample is in the study.
  let rows = [];
  function index() {
    const ids = host.ids();
    const cal = new Map(ids.cal.map((id, i) => [id, i]));
    const test = new Map(ids.test.map((id, i) => [id, i]));
    const model = new Set(shown.request.modelIds);
    rows = shown.out.rows.map((row, order) => {
      const set = cal.has(row.id) ? "cal" : "test";
      const i = set === "cal" ? cal.get(row.id) : test.get(row.id);
      const role = model.has(row.id) ? "calibration" : set === "cal" ? "excluded" : "test";
      return { ...row, set, index: i, role, order };
    });
  }

  /** Test outcomes are withheld while blind (also from numbers computed before blind mode came back). */
  const withheld = (row) => row.role === "test" && (host.hidden() || shown.hidden);
  const t2Limit = (row) => (row.role === "calibration" ? shown.out.limits.t2Calibration : shown.out.limits.t2Prediction);
  function flagsOf(row) {
    const l = shown.out.limits;
    return [
      ...(beyond(row.t2, t2Limit(row)) ? ["T²"] : []),
      ...(beyond(row.q, l.q) ? ["Q"] : []),
      ...(beyond(row.dmodx, l.dmodx) ? ["DModX"] : []),
      ...(row.role === "calibration" && beyond(row.cooksDistance, l.cooksDistance) ? ["Cook"] : []),
      ...(!withheld(row) && beyond(Math.abs(row.studentizedResidual), l.studentized) ? ["|r| > 2"] : []),
    ];
  }

  // ---------------------------------------------------------------- plot

  // Calibration rows of the model and excluded rows (as new samples); test
  // rows are in the table only.
  const plotted = () => (shown ? rows.filter((row) => row.role !== "test") : []);
  /**
   * Leverage of a row at a T² limit. Leverage and T² are the same distance
   * here (h = 1/N + T²/(N - 1), PLS scores centred and orthogonal); the line
   * is drawn only when every row drawn satisfies that to rounding, so it
   * is exactly the library's T² limit.
   */
  function leverageLines() {
    const l = shown.out.limits;
    const n = l.numTraining;
    const scale = Math.max(greatest(plotted().map((row) => Math.abs(row.leverage)).filter(finite)), 1e-300);
    const exact = plotted().every((row) => !finite(row.leverage) || !finite(row.t2) || Math.abs(row.leverage - 1 / n - row.t2 / (n - 1)) <= 1e-9 * scale);
    if (!exact || n < 2) return [];
    const excluded = plotted().some((row) => row.role === "excluded");
    return [
      ...(finite(l.t2Calibration) ? [{ value: 1 / n + l.t2Calibration / (n - 1), label: "T² limit, calibration", dash: [2, 3] }] : []),
      ...(excluded && finite(l.t2Prediction) ? [{ value: 1 / n + l.t2Prediction / (n - 1), label: "T² limit, new", dash: [5, 4] }] : []),
    ];
  }

  function domain() {
    const points = plotted();
    const lines = leverageLines();
    const lev = [...points.map((row) => row.leverage), ...lines.map((line) => line.value)].filter(finite);
    const res = points.map((row) => Math.abs(row.studentizedResidual)).filter(finite);
    const reach = Math.max(shown.out.limits.studentized || 0, greatest(res)) * 1.12 || 1;
    return [[0, Math.max(greatest(lev), 0) * 1.08 || 1], [-reach, reach]];
  }

  const critical = () => getComputedStyle(document.documentElement).getPropertyValue("--critical").trim() || "#dc3c3d";

  function drawPlot(ctx, chart) {
    if (!shown) return;
    const theme = chart.theme;
    const p = chart.plot;
    const l = shown.out.limits;
    ctx.strokeStyle = theme.ink2;
    ctx.fillStyle = theme.ink2;
    ctx.lineWidth = 1;
    ctx.font = `11px ${theme.font}`;
    // |studentized residual| = 2: sampleDiagnostics' screening line.
    for (const value of [l.studentized, -l.studentized]) {
      if (!finite(value)) continue;
      const y = Math.round(chart.sy(value)) + 0.5;
      if (y < p.y || y > p.y + p.h) continue;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p.x, y);
      ctx.lineTo(p.x + p.w, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = "right";
      ctx.fillText(`studentized ${value > 0 ? "+" : "−"}${Math.abs(value)}`, p.x + p.w - 4, value > 0 ? y - 4 : y + 12);
    }
    // Zero residual.
    ctx.strokeStyle = theme.axis;
    ctx.beginPath();
    ctx.moveTo(p.x, Math.round(chart.sy(0)) + 0.5);
    ctx.lineTo(p.x + p.w, Math.round(chart.sy(0)) + 0.5);
    ctx.stroke();
    ctx.strokeStyle = theme.ink2;
    for (const line of leverageLines()) {
      const x = Math.round(chart.sx(line.value)) + 0.5;
      if (x < p.x || x > p.x + p.w) continue;
      ctx.setLineDash(line.dash);
      ctx.beginPath();
      ctx.moveTo(x, p.y);
      ctx.lineTo(x, p.y + p.h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.save();
      ctx.translate(x - 4, p.y + 4);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "right";
      ctx.fillText(line.label, 0, 0);
      ctx.restore();
    }
    const red = critical();
    const points = plotted();
    // Excluded rows hollow and grey, under the others; Cook's distance above
    // 4/N in red, larger and named.
    for (const row of points) {
      if (row.role === "excluded") marker(ctx, "circle", chart.sx(row.leverage), chart.sy(row.studentizedResidual), 4.5, theme.surface, theme.ink2);
    }
    for (const row of points) {
      if (row.role !== "calibration") continue;
      const influential = beyond(row.cooksDistance, l.cooksDistance);
      marker(ctx, "circle", chart.sx(row.leverage), chart.sy(row.studentizedResidual), influential ? 6 : 4.5, influential ? red : theme.series1, theme.surface);
    }
    ctx.font = `600 11px ${theme.font}`;
    ctx.fillStyle = theme.ink;
    ctx.textBaseline = "middle";
    for (const row of points) {
      if (row.role !== "calibration" || !beyond(row.cooksDistance, l.cooksDistance)) continue;
      const x = chart.sx(row.leverage);
      const right = x > p.x + p.w - 40;
      ctx.textAlign = right ? "right" : "left";
      ctx.fillText(row.id, right ? x - 9 : x + 9, chart.sy(row.studentizedResidual));
    }
    ctx.textBaseline = "alphabetic";
  }

  function overlay(ctx, chart) {
    if (!fresh()) return;
    const p = chart.plot;
    const ring = (item, radius, width, label) => {
      const row = item && plotted().find((r) => r.set === item.set && r.index === item.index);
      if (!row || !finite(row.leverage) || !finite(row.studentizedResidual)) return;
      const px = chart.sx(row.leverage);
      const py = chart.sy(row.studentizedResidual);
      if (px < p.x || px > p.x + p.w || py < p.y || py > p.y + p.h) return;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, 2 * Math.PI);
      ctx.strokeStyle = chart.theme.ink;
      ctx.lineWidth = width;
      ctx.stroke();
      if (label) {
        const right = px > p.x + p.w - 40;
        ctx.font = `600 12px ${chart.theme.font}`;
        ctx.textAlign = right ? "right" : "left";
        ctx.textBaseline = "middle";
        const tx = right ? px - radius - 4 : px + radius + 4;
        ctx.lineWidth = 4;
        ctx.strokeStyle = chart.theme.surface;
        ctx.strokeText(row.id, tx, py);
        ctx.fillStyle = chart.theme.ink;
        ctx.fillText(row.id, tx, py);
      }
    };
    const hover = host.hover();
    const selected = host.selected();
    if (!(hover && selected && hover.set === selected.set && hover.index === selected.index)) ring(hover, 8, 1.5, false);
    ring(selected, 9, 2.5, true);
  }

  function nearest(position, chart) {
    let best = null;
    for (const row of plotted()) {
      if (!finite(row.leverage) || !finite(row.studentizedResidual)) continue;
      const distance = Math.hypot(chart.sx(row.leverage) - position.px, chart.sy(row.studentizedResidual) - position.py);
      if (!best || distance < best.distance) best = { row, distance };
    }
    return best && best.distance <= 24 ? best.row : null;
  }

  function tipRows(row) {
    const l = shown.out.limits;
    const ratio = (value, limit) => (finite(value) && finite(limit) ? ` (${(value / limit).toFixed(2)} × limit)` : "");
    return [
      ["Role", row.role === "calibration" ? "calibration (in the model)" : row.role === "excluded" ? "excluded: scored as a new sample" : "test: scored as a new sample"],
      ["Leverage", fixed(row.leverage, 4)],
      ["Studentized residual (measured − fitted)", withheld(row) ? "hidden (blind)" : signed(row.studentizedResidual)],
      ["Cook's distance", row.role === "calibration" ? `${precise(row.cooksDistance)}${finite(l.cooksDistance) ? ` (4/N = ${precise(l.cooksDistance)})` : ""}` : "– (calibration rows only)"],
      ["Hotelling T²", precise(row.t2) + ratio(row.t2, t2Limit(row))],
      ["Q residual", precise(row.q) + ratio(row.q, l.q)],
      ["DModX", precise(row.dmodx) + ratio(row.dmodx, l.dmodx)],
      ["Beyond", flagsOf(row).join(", ") || "no limit"],
      ["Triage", withheld(row) ? "hidden (blind)" : ARCHETYPES[row.archetype] ?? row.archetype],
    ];
  }

  const chart = new Chart($("chart-diagnostics"), {
    xLabel: "Leverage",
    yLabel: "Studentized residual (measured − fitted)",
    draw: (ctx, c) => drawPlot(ctx, c),
    overlay: (ctx, c) => overlay(ctx, c),
    onMove: (position) => {
      // Numbers of an earlier model (or study) are not offered: their rows may name other samples now.
      const row = fresh() && position.inside ? nearest(position, chart) : null;
      if (!row) return host.clearHover();
      host.showTip(position, `${row.set === "cal" ? "Calibration" : "Test"} ${host.noun()} ${row.id}`, tipRows(row));
      host.setHover({ set: row.set, index: row.index });
    },
    onLeave: () => host.clearHover(),
    onClick: (position) => {
      if (!fresh()) return staleTap();
      const row = nearest(position, chart);
      if (row) host.select({ set: row.set, index: row.index });
    },
  });
  host.register(chart);

  // ---------------------------------------------------------------- table

  const COLUMNS = [
    { key: "id", label: "Sample", text: (row) => row.id, value: (row) => row.order, first: "ascending" },
    { key: "role", label: "Role", align: "left", text: (row) => row.role, value: (row) => ["calibration", "excluded", "test"].indexOf(row.role), first: "ascending" },
    { key: "leverage", label: "Leverage", text: (row) => fixed(row.leverage), value: (row) => row.leverage },
    { key: "studentizedResidual", label: "Studentized residual", text: (row) => (withheld(row) ? "hidden" : signed(row.studentizedResidual)), value: (row) => (withheld(row) ? NaN : row.studentizedResidual) },
    { key: "cooksDistance", label: "Cook's distance", text: (row) => precise(row.cooksDistance), value: (row) => row.cooksDistance },
    { key: "t2", label: "T²", text: (row) => precise(row.t2), value: (row) => row.t2 },
    { key: "q", label: "Q", text: (row) => precise(row.q), value: (row) => row.q },
    { key: "dmodx", label: "DModX", text: (row) => precise(row.dmodx), value: (row) => row.dmodx },
    { key: "flags", label: "Beyond", align: "left", text: (row) => flagsOf(row).join(", ") || "–", value: (row) => flagsOf(row).length },
    { key: "archetype", label: "Triage", align: "left", text: (row) => (withheld(row) ? "hidden" : ARCHETYPES[row.archetype] ?? row.archetype), value: (row) => (withheld(row) ? NaN : Object.keys(ARCHETYPES).indexOf(row.archetype)) },
  ];
  // null: study order (calibration, then test).
  let sort = null; // { key, direction: "ascending" | "descending" }

  function ordered() {
    if (!sort) return rows.slice();
    const column = COLUMNS.find((c) => c.key === sort.key);
    const sign = sort.direction === "ascending" ? 1 : -1;
    // Values that do not exist (or are hidden) go last either way; ties keep study order.
    return rows.slice().sort((a, b) => {
      const va = column.value(a);
      const vb = column.value(b);
      if (!finite(va) || !finite(vb)) return (finite(va) ? -1 : finite(vb) ? 1 : 0) || a.order - b.order;
      return sign * (va - vb) || a.order - b.order;
    });
  }

  function setSort(key) {
    const column = COLUMNS.find((c) => c.key === key);
    const first = column.first ?? "descending";
    sort = sort?.key === key ? { key, direction: sort.direction === "ascending" ? "descending" : "ascending" } : { key, direction: first };
    drawTable();
    table.querySelector(`th[data-key="${key}"] button`)?.focus();
  }

  function drawTable() {
    table.replaceChildren();
    if (!shown) return;
    const caption = table.createCaption();
    caption.className = "visually-hidden";
    caption.textContent = `Sample diagnostics of the ${shown.out.limits.components}-component model, one row per sample. Column headers sort the table.`;
    const head = table.createTHead().insertRow();
    for (const column of COLUMNS) {
      const th = document.createElement("th");
      th.scope = "col";
      th.dataset.key = column.key;
      th.setAttribute("aria-sort", sort?.key === column.key ? sort.direction : "none");
      if (column.align === "left") th.className = "text";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sort";
      button.textContent = column.label;
      const arrow = document.createElement("span");
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = sort?.key === column.key ? (sort.direction === "ascending" ? " ▲" : " ▼") : "";
      button.append(arrow);
      button.addEventListener("click", () => setSort(column.key));
      th.append(button);
      head.append(th);
    }
    const body = table.createTBody();
    const selected = host.selected();
    for (const row of ordered()) {
      const tr = body.insertRow();
      tr.dataset.id = row.id;
      tr.dataset.set = row.set;
      tr.dataset.index = String(row.index);
      tr.classList.toggle("selected", Boolean(selected && selected.set === row.set && selected.index === row.index));
      if (row.role !== "calibration") tr.classList.add("new-row");
      COLUMNS.forEach((column, k) => {
        const cell = tr.insertCell();
        if (k === 0) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "row-id";
          button.textContent = row.id;
          button.setAttribute("aria-label", `Select ${row.role === "test" ? "test" : "calibration"} ${host.noun()} ${row.id}`);
          cell.append(button);
        } else cell.textContent = column.text(row);
        if (column.align === "left") cell.className = "text";
      });
      tr.addEventListener("click", () => {
        if (fresh()) host.select({ set: row.set, index: row.index });
        else staleTap();
      });
    }
    const missing = shown.out.notes;
    if (missing.length) {
      const tr = body.insertRow();
      const cell = tr.insertCell();
      cell.colSpan = COLUMNS.length;
      cell.className = "note";
      cell.textContent = `Not scored: ${missing.map((note) => `${note.id} (${plainWords(note.message)})`).join("; ")}`;
    }
  }

  // ---------------------------------------------------------------- selection and curation

  // The sample the typed reason and the curation's last answer belong to:
  // when the selection changes both are cleared, so a reason is never
  // recorded for another sample than the one it was typed for.
  let actionsFor = null;
  const selectedKey = () => (host.selected() ? `${host.studyKey()}|${host.selected().set}|${host.selected().index}` : null);
  function actionStatus(text) {
    $("diagnostics-action-status").textContent = text;
  }

  function drawActions() {
    const selected = host.selected();
    if (actionsFor !== selectedKey()) {
      $("diagnostics-reason").value = "";
      $("diagnostics-action-status").textContent = "";
      actionsFor = selectedKey();
    }
    const actions = $("diagnostics-actions");
    if (!selected || !host.result()) {
      actions.hidden = true;
      return;
    }
    actions.hidden = false;
    const row = shown ? rows.find((r) => r.set === selected.set && r.index === selected.index) : null;
    const id = host.ids()[selected.set][selected.index];
    const strong = document.createElement("strong");
    strong.textContent = `${selected.set === "cal" ? "Calibration" : "Test"} ${host.noun()} ${id}`;
    const detail =
      row && fresh()
        ? `: leverage ${fixed(row.leverage)}, studentized residual (measured − fitted) ${withheld(row) ? "hidden (blind)" : signed(row.studentizedResidual)}` +
          (row.role === "calibration" ? `, Cook's distance ${precise(row.cooksDistance)}` : row.role === "excluded" ? ", excluded (scored as a new sample)" : "") +
          `; beyond: ${flagsOf(row).join(", ") || "no limit"}.`
        : ".";
    $("diagnostics-selected").replaceChildren(strong, detail);
    const cal = selected.set === "cal";
    // As the curation log says now (the model may still be refitting).
    const excluded = cal && host.curated(id);
    $("diagnostics-reason").hidden = !cal || excluded;
    $("diagnostics-exclude").hidden = !cal || excluded;
    $("diagnostics-restore").hidden = !excluded;
    $("diagnostics-test-note").hidden = cal;
  }

  $("diagnostics-exclude").addEventListener("click", async () => {
    const selected = host.selected();
    if (selected?.set !== "cal") return;
    if (selectedKey() !== actionsFor) return actionStatus("The selection changed; type the reason again for this sample.");
    // The page's own exclusion: the same checks, reason, curation log and blind-mode entry as Exclude from calibration.
    const typedFor = selectedKey();
    const done = await host.excludeSample(selected.index, $("diagnostics-reason").value);
    // Only for the sample still selected: another selected meanwhile keeps the reason typed for it.
    if (selectedKey() !== typedFor) return;
    if (done) $("diagnostics-reason").value = "";
    // What the curation said (done, why not, or that it is still recording), here too.
    actionStatus(host.curationStatus());
  });
  $("diagnostics-reason").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("diagnostics-exclude").click();
    }
  });
  $("diagnostics-restore").addEventListener("click", async () => {
    const selected = host.selected();
    if (selected?.set !== "cal") return;
    const restoredFor = selectedKey();
    await host.restoreSample(host.ids().cal[selected.index]);
    if (selectedKey() === restoredFor) actionStatus(host.curationStatus());
  });

  // ---------------------------------------------------------------- export

  /** One row per sample (calibration in study order, then test), as the other exports. */
  function csv() {
    const { cell, num, flag, beyondFlag, text } = host.csv;
    const l = shown.out.limits;
    const ids = host.ids();
    const byId = new Map(rows.map((row) => [`${row.set}:${row.index}`, row]));
    const header = [
      "id", "role", "excluded", "cohort", "components",
      "leverage", "studentized_residual", "studentized_limit", "studentized_beyond",
      "cooks_distance", "cooks_limit", "cooks_beyond",
      "t2", "t2_limit", "t2_beyond", "q", "q_limit", "q_beyond", "dmodx", "dmodx_limit", "dmodx_beyond", "triage",
    ];
    const lines = [...ids.cal.map((_, i) => ["cal", i]), ...ids.test.map((_, i) => ["test", i])].map(([set, i]) => {
      const excluded = set === "cal" && host.isExcluded("cal", i);
      const front = [cell(ids[set][i]), set === "cal" ? "calibration" : "test", flag(excluded), set === "cal" && !excluded ? "calibration" : "new", num(l.stableComponents)];
      const row = byId.get(`${set}:${i}`);
      if (!row) return [...front, ...Array(header.length - front.length).fill("")];
      const own = row.role === "calibration";
      const hide = withheld(row);
      const r = row.studentizedResidual;
      return [
        ...front,
        num(row.leverage), hide ? "" : num(r), num(l.studentized), hide ? "" : beyondFlag(Math.abs(r), l.studentized),
        own ? num(row.cooksDistance) : "", own ? num(l.cooksDistance) : "", own ? beyondFlag(row.cooksDistance, l.cooksDistance) : "",
        num(row.t2), num(t2Limit(row)), beyondFlag(row.t2, t2Limit(row)), num(row.q), num(l.q), beyondFlag(row.q, l.q), num(row.dmodx), num(l.dmodx), beyondFlag(row.dmodx, l.dmodx),
        hide ? "" : row.archetype,
      ];
    });
    return text(header, lines);
  }

  function exportCsv(statusElement) {
    if (!host.result()) {
      statusElement.textContent = host.none?.() ?? "Still computing; try again in a moment.";
      return;
    }
    if (!fresh()) {
      // Computed only on demand: open the card and compute, then offer the file.
      if (!panel.open) panel.open = true;
      want();
      statusElement.textContent = failure ? `The sample diagnostics could not be computed: ${failure.message}` : "Computing the sample diagnostics of this model; tap again in a moment to download them.";
      return;
    }
    const name = host.exportName("sample-diagnostics");
    host.download(name, csv(), "text/csv");
    statusElement.textContent = `${name} offered for download, made on this device. On an iPad, Safari asks before saving it (by default to Downloads in Files).`;
  }
  $("diagnostics-download").addEventListener("click", () => exportCsv(status));
  $("export-sample-diagnostics")?.addEventListener("click", () => exportCsv($("export-status")));

  // ---------------------------------------------------------------- drawing

  /** A live region is read out when its text changes: change it only then. */
  function say(text, fail = false) {
    const className = fail ? "code-status fail" : "code-status";
    if (status.className !== className) status.className = className;
    if (status.textContent !== text) status.textContent = text;
  }

  function staleTap() {
    say(host.result() ? "These numbers belong to an earlier model; the new ones are being computed. Tap again once they are drawn." : "Waiting for the model to be fitted.");
  }

  function showStatus() {
    say(statusText(), Boolean(failure && failure.result === host.result() && failure.hidden === host.hidden()));
  }

  function statusText() {
    const result = host.result();
    if (!result) return panel.open ? (host.none?.() ?? "Waiting for the model to be fitted.") : "";
    if (failure && failure.result === result && failure.hidden === host.hidden()) return `The sample diagnostics could not be computed for this model: ${failure.message}${shown ? " The numbers below, in grey, are of an earlier model." : ""}`;
    if (!fresh()) return `Computing the sample diagnostics of ${host.modelText()}…`;
    const l = shown.out.limits;
    const counts = { excluded: rows.filter((r) => r.role === "excluded").length, test: rows.filter((r) => r.role === "test").length };
    return scoredText(host.modelText(), l, counts, shown.out.notes.map((note) => note.id));
  }
  /** What the numbers drawn are of, and what the lines mean. */
  function scoredText(model, l, counts, notScored) {
    const nouns = (count) => `${count} ${host.noun(count !== 1)}`;
    const others = [...(counts.excluded ? [`${counts.excluded} excluded`] : []), ...(counts.test ? [`${counts.test} test`] : [])];
    return (
      `${model}: ${nouns(l.numTraining)} in the model` +
      (others.length ? `; ${others.join(" and ")} scored as new samples` : "") +
      `. Lines: |studentized residual| = ${l.studentized} and, in red, Cook's distance above 4/N = ${precise(l.cooksDistance)} (screening lines, not confidence limits)` +
      `; 95 % limits: T² ${precise(l.t2Calibration)} for a calibration row and ${precise(l.t2Prediction)} for a new one, Q ${precise(l.q)} (Jackson–Mudholkar), DModX ${precise(l.dmodx)}.` +
      (l.stableComponents < l.components ? ` Only ${l.stableComponents} of ${l.components} components are stable; the diagnostics use those.` : "") +
      (notScored.length ? ` Not scored: ${notScored.join(", ")}.` : "") +
      (host.hidden() && counts.test ? ` Blind: the test ${host.noun(true)}' studentized residuals are hidden until you lock the model.` : "")
    );
  }

  function draw() {
    refreshBusy();
    showStatus();
    panel.classList.toggle("stale", Boolean(shown) && !fresh());
    if (shown) {
      // Stale numbers fade until the new ones arrive; withheld values are masked whatever they were computed with.
      const [x, y] = domain();
      chart.setDomain(x, y);
    }
    const lines = shown ? leverageLines() : [];
    $("diagnostics-line-key").hidden = !lines.length;
    $("diagnostics-excluded-key").hidden = !rows.some((row) => row.role === "excluded");
    drawTable();
    drawActions();
    chart.render();
    $("diagnostics-download").disabled = !fresh();
  }

  panel.addEventListener("toggle", () => {
    if (panel.open) {
      want();
      draw();
    } else {
      // Closed: free the worker's memory (an iPad has little); reopening starts a new one.
      stopWorker();
      wanted = null;
      refreshBusy();
    }
  });

  /** Numbers of another study are dropped at once: their rows would name other samples. So are those of the model before one that has none. */
  function forgetOtherStudy() {
    if (shown && (shown.dataset !== host.dataset() || host.none?.())) {
      shown = null;
      rows = [];
      return true;
    }
    return false;
  }

  return {
    /** Room for what the diagnostics of a model asked for can say (`model`: its text, `excluded`: how many samples it leaves out), so that they move nothing when they come. */
    keepRoom(model, excluded) {
      if (!panel.open) return;
      const { cal, test } = host.ids();
      const wide = -8.88e-88;
      const limits = { numTraining: cal.length, studentized: 2, cooksDistance: 0.0888, t2Calibration: 88.8, t2Prediction: 88.8, q: wide, dmodx: 88.8, stableComponents: 1, components: 1 };
      host.keepRoom(status.parentElement, scoredText(model, limits, { excluded, test: test.length }, []));
    },
    /** The model or blind state changed (the page redrew). */
    update() {
      const forgotten = forgetOtherStudy();
      if (!panel.open) return;
      want();
      if (forgotten || host.result() || shown || host.none?.()) draw();
    },
    /** The selected sample changed. */
    selectionChanged() {
      if (!panel.open) return;
      const selected = host.selected();
      for (const tr of table.querySelectorAll("tbody tr[data-id]")) {
        tr.classList.toggle("selected", Boolean(selected && selected.set === tr.dataset.set && selected.index === Number(tr.dataset.index)));
      }
      drawActions();
    },
    /** For automated checks: what the card shows, at full precision. */
    inspect() {
      const rect = chart.canvas.getBoundingClientRect();
      return {
        open: panel.open,
        fresh: fresh(),
        busy: busy(),
        where: computedOn,
        failure: failure?.message ?? null,
        limits: shown ? { ...shown.out.limits } : null,
        lines: shown ? leverageLines().map(({ value, label }) => ({ value, label })) : [],
        plotted: shown ? plotted().map((row) => row.id) : [],
        tableOrder: [...table.querySelectorAll("tbody tr[data-id]")].map((tr) => tr.dataset.id),
        sort,
        rows: shown
          ? rows.map((row) => ({
              id: row.id, set: row.set, index: row.index, role: row.role, leverage: row.leverage, cooksDistance: row.cooksDistance, t2: row.t2, q: row.q, dmodx: row.dmodx,
              studentizedResidual: withheld(row) ? null : row.studentizedResidual, archetype: withheld(row) ? null : row.archetype, flags: flagsOf(row),
            }))
          : [],
        point(id) {
          const row = plotted().find((r) => r.id === id);
          return row ? { x: rect.left + chart.sx(row.leverage), y: rect.top + chart.sy(row.studentizedResidual) } : null;
        },
        requests: seq,
        restarts,
        mostOnPage,
        drawnSeqs: drawnSeqs.slice(),
        // Test rows of the answer drawn whose studentized residual is a number (0 while blind: no reference reached the computation).
        rawFiniteTestResiduals: shown ? rows.filter((row) => row.role === "test" && finite(row.studentizedResidual)).length : null,
        // References withheld from the computation drawn (blind: the test rows).
        blanked: shown ? shown.request.blankIds.length : null,
      };
    },
  };
}

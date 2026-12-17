// The Model checks card: model-selection tools of patworks.js run on the
// model on screen, from the page.
//
//   Permutation test   pw.permutationTest of the page's pipeline template
//   Interval PLS       pw.intervalPLSSearch (or multiIntervalPLSSearch,
//                      forward) with the page's preprocessing
//   Preprocessing      pw.gridSearch over a few preprocessing chains and
//                      every latent-variable count
//
// app.js gives the model on screen as public-API pieces (checkedModel():
// its calibration rows only, its template, folds and code); every check runs
// in model-checks-worker.js, one at a time, so the page stays usable and
// Stop ends a run by terminating the worker. Nothing here reads a test row:
// the page never even posts one (these checks are allowed in blind mode).
// A result belongs to the model it was run on (its key): when the model on
// screen changes, the result is kept but marked stale, and what it offers
// to apply is disabled until it is run again.

import { Chart, padded } from "./plot.js";

export const PERMUTATION_SEED = 2300; // patworks.js's default, shown on the page
const MAX_INTERVALS = 3; // forward combination: at most this many windows

const $ = (id) => document.getElementById(id);
const fixed = (value, digits = 4) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
const range = (from, to) => (to < from ? [to, from] : [from, to]);
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;

/** Model step as code: pw.pls({ ... }) or pw.pcr({ ... }), with `components` as given. */
function modelCode(step, components) {
  const name = { pls1: "pls", pcr: "pcr", mlr: "mlr" }[step.op] ?? step.op;
  const options = Object.entries(step)
    .filter(([key]) => !["op", "version", "center"].includes(key))
    .map(([key, value]) => `${key}: ${key === "components" ? components : JSON.stringify(value)}`);
  return `pw.${name}({ ${options.join(", ")} })`;
}

/** The lowest finite value of a list and its first position (ties keep the earlier one). */
function lowest(values) {
  let best = -1;
  values.forEach((v, k) => {
    if (Number.isFinite(v) && (best < 0 || v < values[best])) best = k;
  });
  return best < 0 ? { index: -1, value: NaN } : { index: best, value: values[best] };
}

export function attachModelChecks({ current, setWindow, usePreprocess, candidates }) {
  let worker = null;
  let running = null; // { kind, id, started, timer, model }
  let jobs = 0;
  let lastSent = null; // what the last job was given (ids and roles), for the page checks
  let shown = null; // the model on screen, as current() last gave it (refresh())
  const results = { permutation: null, intervals: null, grid: null }; // { model, data, ms, code, ... }
  const blocks = {
    permutation: { run: $("perm-run"), stop: $("perm-stop"), status: $("perm-status"), box: $("check-perm") },
    intervals: { run: $("ipls-run"), stop: $("ipls-stop"), status: $("ipls-status"), box: $("check-ipls") },
    grid: { run: $("grid-run"), stop: $("grid-stop"), status: $("grid-status"), box: $("check-grid") },
  };

  // ------------------------------------------------------------ charts

  const permChart = new Chart($("chart-perm"), {
    xLabel: () => `RMSECV${results.permutation?.model.unit ? ` (${results.permutation.model.unit})` : ""}`,
    yLabel: "Shuffles",
    margin: { left: 58, right: 16, top: 22, bottom: 42 },
    draw: drawPermutation,
  });
  const iplsChart = new Chart($("chart-ipls"), {
    xLabel: () => results.intervals?.model.axisLabel ?? "",
    yLabel: () => `RMSECV${results.intervals?.model.unit ? ` (${results.intervals.model.unit})` : ""}`,
    margin: { left: 58, right: 16, top: 22, bottom: 42 },
    draw: drawIntervals,
    onClick: (position) => {
      const r = results.intervals;
      if (!r) return;
      const k = r.data.windows.findIndex((w) => {
        const [lo, hi] = range(...w.span);
        return position.x >= lo - r.half && position.x <= hi + r.half;
      });
      if (k >= 0) describeInterval(k);
    },
  });

  function drawPermutation(ctx, chart) {
    const r = results.permutation;
    if (!r) return;
    const { nullStatistics, observedStatistic } = r.data;
    const t = chart.theme;
    // Bins of equal width over the shuffled values and the observed one.
    let lo = observedStatistic;
    let hi = observedStatistic;
    for (const v of nullStatistics) if (Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
    const bins = Math.max(8, Math.min(40, Math.round(Math.sqrt(nullStatistics.length) * 2)));
    const width = (hi - lo) / bins || 1;
    const counts = new Array(bins).fill(0);
    for (const v of nullStatistics) if (Number.isFinite(v)) counts[Math.min(bins - 1, Math.floor((v - lo) / width))]++;
    chart.setDomain(padded(lo, hi, 0.04), [0, Math.max(...counts) * 1.12 || 1]);
    ctx.fillStyle = t.ink2;
    ctx.globalAlpha = 0.45;
    counts.forEach((count, k) => {
      if (!count) return;
      const x0 = chart.sx(lo + k * width) + 1;
      const x1 = chart.sx(lo + (k + 1) * width) - 1;
      ctx.fillRect(x0, chart.sy(count), Math.max(1, x1 - x0), chart.sy(0) - chart.sy(count));
    });
    ctx.globalAlpha = 1;
    const x = Math.round(chart.sx(observedStatistic)) + 0.5;
    ctx.strokeStyle = t.series2;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, chart.plot.y);
    ctx.lineTo(x, chart.plot.y + chart.plot.h);
    ctx.stroke();
    ctx.fillStyle = t.ink;
    ctx.font = `12px ${t.font}`;
    ctx.textBaseline = "top";
    ctx.textAlign = x > chart.plot.x + chart.plot.w * 0.7 ? "right" : "left";
    ctx.fillText(`real responses ${fixed(observedStatistic, 3)}`, x + (ctx.textAlign === "left" ? 5 : -5), chart.plot.y + 2);
  }

  function drawIntervals(ctx, chart) {
    const r = results.intervals;
    if (!r) return;
    const t = chart.theme;
    const { windows } = r.data;
    const best = windows.map((w) => lowest(w.rmsecv));
    const top = Math.max(r.model.rmsecv || 0, ...best.map((b) => (Number.isFinite(b.value) ? b.value : 0)));
    const first = windows[0].span[0];
    const last = windows[windows.length - 1].span[1];
    chart.setDomain([first - Math.sign(last - first) * r.half, last + Math.sign(last - first) * r.half], [0, top * 1.12 || 1]);
    ctx.font = `11px ${t.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    windows.forEach((w, k) => {
      const [lo, hi] = range(...w.span);
      const xa = chart.sx(lo - r.half);
      const xb = chart.sx(hi + r.half);
      const x0 = Math.min(xa, xb) + 1;
      const x1 = Math.max(xa, xb) - 1;
      if (!Number.isFinite(best[k].value)) return;
      const y = chart.sy(best[k].value);
      ctx.fillStyle = r.selected.has(k) ? t.series1 : t.ink2;
      ctx.globalAlpha = r.selected.has(k) ? 1 : 0.35;
      ctx.fillRect(x0, y, Math.max(1, x1 - x0), chart.sy(0) - y);
      ctx.globalAlpha = 1;
      if (x1 - x0 >= 16) {
        ctx.fillStyle = t.ink2;
        ctx.fillText(String(r.data.components[best[k].index]), (x0 + x1) / 2, y - 2);
      }
    });
    if (Number.isFinite(r.model.rmsecv)) {
      const y = Math.round(chart.sy(r.model.rmsecv)) + 0.5;
      ctx.strokeStyle = t.ink2;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(chart.plot.x, y);
      ctx.lineTo(chart.plot.x + chart.plot.w, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // ------------------------------------------------------------ worker

  function ensureWorker() {
    if (!worker) {
      worker = new Worker(new URL("./model-checks-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = onMessage;
      worker.onerror = (event) => {
        event.preventDefault?.();
        finish("failed", { message: event.message || "The worker failed to start." });
      };
    }
    return worker;
  }

  function busy(on) {
    if (on) document.body.dataset.checks = "1";
    else delete document.body.dataset.checks;
    for (const [kind, block] of Object.entries(blocks)) {
      block.run.disabled = on || !shown;
      block.stop.disabled = !(on && running?.kind === kind);
    }
  }

  function start(kind, job, model, code, extra = {}) {
    if (running) return;
    const id = ++jobs;
    const data = { ...model.calibration };
    lastSent = { kind, ids: [...data.ids], roles: [...data.roles] };
    running = { kind, id, started: performance.now(), model, code, extra, timer: null, done: 0, total: 0 };
    const block = blocks[kind];
    block.status.className = "code-status";
    const tick = () => {
      if (!running || running.id !== id) return;
      const ms = performance.now() - running.started;
      const left = running.done ? ((running.total - running.done) * ms) / running.done : NaN;
      block.status.textContent = running.total
        ? `Running… ${running.done} of ${running.total} ${extra.unit ?? "steps"} (${seconds(ms)}${running.done < running.total && Number.isFinite(left) ? `, about ${seconds(left)} left` : ""}). Stop ends it.`
        : `Running… (${seconds(ms)}). Stop ends it.`;
    };
    tick();
    running.timer = setInterval(tick, 250);
    running.tick = tick;
    busy(true);
    try {
      ensureWorker().postMessage({ ...job, id, kind, data });
    } catch (error) {
      finish("failed", { message: error.message });
    }
  }

  function onMessage({ data: message }) {
    if (!running || message.id !== running.id) return;
    if (message.type === "progress") {
      running.done = message.done;
      running.total = message.total;
      running.tick();
      return;
    }
    if (message.type === "done") finish("done", message);
    else finish("failed", message);
  }

  function finish(outcome, message) {
    const job = running;
    if (!job) return;
    clearInterval(job.timer);
    running = null;
    const block = blocks[job.kind];
    if (outcome === "done") {
      results[job.kind] = { model: job.model, data: message.result, ms: message.ms, code: job.code, ...job.extra };
      block.status.textContent = "";
    } else if (outcome === "stopped") {
      block.status.textContent = `Stopped after ${seconds(performance.now() - job.started)}; ${results[job.kind] ? "the result below is from an earlier run." : "no result."}`;
    } else {
      block.status.className = "code-status fail";
      block.status.textContent = `The check failed: ${message.message}`;
    }
    busy(false);
    render(job.kind);
  }

  function stop() {
    if (!running) return;
    worker?.terminate();
    worker = null;
    finish("stopped");
  }

  // ------------------------------------------------------------ runs

  function runPermutation() {
    const model = (shown = current());
    if (!model) return;
    const count = Number($("perm-count").value);
    const steps = model.template.steps;
    const code = [
      `// Permutation test of the model on screen: calibration rows only (no test row is read).`,
      ...model.prelude,
      ``,
      `const template = ${model.templateCode};`,
      `const perm = await pw.permutationTest(template, cal, { cv: ${model.cvCode}, numPermutations: ${count}, seed: ${PERMUTATION_SEED} });`,
      `console.log({ rmsecv: perm.observedStatistic, pValue: perm.pValue, extremeCount: perm.extremeCount, numPermutations: perm.numPermutations });`,
    ].join("\n");
    start("permutation", { steps, cv: model.cv, numPermutations: count, seed: PERMUTATION_SEED }, model, code, { unit: "shuffles" });
  }

  function runIntervals() {
    const model = (shown = current());
    if (!model) return;
    const count = Number($("ipls-count").value);
    const mode = $("ipls-mode").value;
    const width = Math.ceil(model.calibration.cols / count);
    const components = Array.from({ length: model.maxComponents }, (_, k) => k + 1);
    const excluded = model.excludedFeatures.length
      ? [
          `// The excluded variables of the window, left out of every interval (after the preprocessing, as in the model).`,
          `const kept = ${JSON.stringify(model.keptRanges)};`,
          `const excludedFeatures = [...cal.axis.keys()].filter((j) => !kept.some(([lo, hi]) => cal.axis[j] >= lo && cal.axis[j] <= hi));`,
        ]
      : [];
    const options = `width: ${width}, components: [${components.join(", ")}], steps: [${model.preCode.join(", ")}], ...${model.cvCode}${excluded.length ? ", excludedFeatures" : ""}, refit: false`;
    const code = [
      `// Interval PLS on the calibration rows of the model on screen (no test row is read).`,
      ...model.prelude,
      ...excluded,
      ``,
      `// The preprocessing is applied to the whole window inside every training fold, then each interval is cut.`,
      `const ipls = await pw.intervalPLSSearch(cal, { ${options} });`,
      `console.table(ipls.intervals.map((w, k) => ({ interval: k + 1, from: w.axis?.[0], to: w.axis?.[1], rmsecv: Math.min(...Array.from(ipls.rmsecv[k]).filter(Number.isFinite)) })));`,
      `console.log({ bestInterval: ipls.bestInterval, bestComponents: ipls.bestComponents, rmsecv: ipls.bestScore });`,
      ...(mode === "forward"
        ? [
            `const multi = await pw.multiIntervalPLSSearch(cal, { ${options}, strategy: "forward", maxIntervals: ${MAX_INTERVALS} });`,
            `console.log({ selectedIntervals: multi.selectedIntervals, bestComponents: multi.bestComponents, rmsecv: multi.bestScore });`,
          ]
        : []),
    ].join("\n");
    start(
      "intervals",
      { pre: model.pre, cv: model.cv, width, components, excludedFeatures: model.excludedFeatures, mode, maxIntervals: MAX_INTERVALS },
      model,
      code,
      { mode, count },
    );
  }

  function runGrid() {
    const model = (shown = current());
    if (!model) return;
    const list = candidates();
    const components = Array.from({ length: model.maxComponents }, (_, k) => k + 1);
    const modelStep = model.template.steps[model.template.steps.length - 1];
    const code = [
      `// Preprocessing chains compared on the calibration rows of the model on screen (no test row is read).`,
      ...model.prelude,
      ``,
      `const recipes = [`,
      ...list.map((c) => `  [${c.code.join(", ")}], // ${c.label}`),
      `];`,
      `const factory = ({ recipe, components }) => pw.pipeline(...recipes[recipe], ${modelCode(modelStep, "components")});`,
      `const grid = pw.parameterGrid({ components: [${components.join(", ")}], recipe: [${list.map((_, k) => k).join(", ")}] });`,
      `const search = await pw.gridSearch(factory, grid, cal, { ...${model.cvCode}, refit: false });`,
      `console.table(search.results.map((r) => ({ recipe: r.parameters.recipe, components: r.parameters.components, rmsecv: r.score, status: r.status })));`,
    ].join("\n");
    start(
      "grid",
      { recipes: list.map((c) => c.steps), model: { ...modelStep }, components, cv: model.cv },
      model,
      code,
      { candidates: list, unit: "cross-validations" },
    );
  }

  // ------------------------------------------------------------ results

  const stale = (kind) => Boolean(results[kind] && results[kind].model.key !== shown?.key);

  function staleNote(kind) {
    const r = results[kind];
    return stale(kind) ? `Stale: computed for ${r.model.text}. The model on screen has changed since; run the check again.` : "";
  }

  function renderPermutation() {
    const r = results.permutation;
    $("perm-result").hidden = !r;
    if (!r) return;
    const { pValue, observedStatistic, nullStatistics, extremeCount, numPermutations, seed, warnings } = r.data;
    const m = r.model;
    const finite = nullStatistics.filter(Number.isFinite);
    const least = Math.min(...finite);
    const unit = m.unit ? ` ${m.unit}` : "";
    const smallest = 1 / (numPermutations + 1);
    const reading =
      extremeCount === 0
        ? `None of the ${numPermutations} models fitted to shuffled reference values reached an RMSECV as low as the real one (the lowest was ${fixed(least)}${unit}), so p is the smallest ${numPermutations} shuffles can give: the model's cross-validated accuracy is very unlikely to come from chance correlation.`
        : pValue <= 0.05
          ? `${extremeCount} of the ${numPermutations} models fitted to shuffled reference values did at least as well as the real one: chance alone rarely gives an RMSECV this low.`
          : `${extremeCount} of the ${numPermutations} models fitted to shuffled reference values did at least as well as the real one: the model does not clearly beat chance correlation.`;
    $("perm-text").textContent =
      `Calibration cross-validation only. RMSECV with the real reference values ${fixed(observedStatistic)}${unit}; ` +
      `p = (1 + ${extremeCount}) / (1 + ${numPermutations}) = ${pValue.toPrecision(3)}` +
      `${extremeCount === 0 ? ` (the smallest possible, 1/${numPermutations + 1} = ${smallest.toPrecision(3)})` : ""}. ${reading} ` +
      `${m.lv} latent variables in every shuffle${m.lvAuto ? " (chosen on the real responses as the lowest RMSECV and not chosen again per shuffle, so p is slightly optimistic)" : ""}; ` +
      `${r.data.rows} calibration ${r.data.rows === 1 ? m.noun : m.nouns}, the folds above, seed ${seed}; ${seconds(r.ms)} in a worker.` +
      (warnings.length ? ` ${warnings.join(" ")}` : "");
    $("chart-perm").setAttribute(
      "aria-label",
      `Histogram of the RMSECV of ${numPermutations} models fitted to shuffled reference values, from ${fixed(least)} to ${fixed(Math.max(...finite))}, with the real RMSECV ${fixed(observedStatistic)} marked.`,
    );
    permChart.render();
  }

  function renderIntervals() {
    const r = results.intervals;
    $("ipls-result").hidden = !r;
    if (!r) return;
    const { windows, components, selectedIntervals, multi, bestInterval } = r.data;
    const m = r.model;
    const axis = (a, b) => `${Math.min(a, b)}–${Math.max(a, b)}${m.axisUnit ? ` ${m.axisUnit}` : ""}`;
    r.selected = new Set(selectedIntervals);
    // Half the axis step, so that a bar covers its variables.
    const w0 = windows[0];
    const cut = Math.min(r.data.width, r.data.cols);
    r.half = cut > 1 ? Math.abs(w0.span[1] - w0.span[0]) / (cut - 1) / 2 : 0;
    const chosen = [...r.selected].sort((a, b) => a - b);
    const contiguous = chosen.every((k, i) => i === 0 || k === chosen[i - 1] + 1);
    const bounds = (list) => {
      const values = list.flatMap((k) => windows[k].span);
      return [Math.min(...values), Math.max(...values)];
    };
    const unit = m.unit ? ` ${m.unit}` : "";
    const best = windows.map((w) => lowest(w.rmsecv));
    const score = multi ? multi.bestScore : r.data.bestScore;
    const lvs = multi ? multi.bestComponents : r.data.bestComponents;
    const what =
      chosen.length === 1
        ? `The best interval is ${chosen[0] + 1}, ${axis(...windows[chosen[0]].span)}: RMSECV ${fixed(score)}${unit} with ${lvs} LV`
        : `Forward combination chose intervals ${chosen.map((k) => k + 1).join(", ")} (${chosen.map((k) => axis(...windows[k].span)).join(", ")}): RMSECV ${fixed(score)}${unit} with ${lvs} LV`;
    $("ipls-text").textContent =
      `Calibration cross-validation only. ${what}; the whole window gives ${fixed(m.rmsecv)}${unit} with ${m.lv} LV (dashed line). ` +
      `Bars: the lowest RMSECV of each interval over 1–${components[components.length - 1]} LV (the count above each bar). ` +
      `${windows.length} intervals of ${r.data.width} variables of ${axis(m.from, m.to)}, ${m.preprocess === "none" ? "no preprocessing" : "preprocessed over the whole window before each interval is cut"}; ` +
      `the best of many intervals is optimistic. ${seconds(r.ms)} in a worker.`;
    $("ipls-text").textContent += r.data.warnings.length ? ` ${r.data.warnings.join(" ")}` : "";
    // What the page's window (one range) can take.
    const actions = $("ipls-actions");
    actions.replaceChildren();
    const offer = (label, from, to, id) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = id;
      button.textContent = label;
      button.disabled = stale("intervals");
      button.addEventListener("click", () => setWindow(from, to));
      actions.append(button);
    };
    const note = $("ipls-note");
    if (contiguous) {
      const [from, to] = bounds(chosen);
      offer(`Use this window (${axis(from, to)})`, from, to, "ipls-use");
      note.textContent = `Sets the wavelength window above, as typing it would; the model is then refitted with the preprocessing on that window alone, so its RMSECV differs from the bar's.`;
    } else {
      const [from, to] = bounds(chosen);
      const [bFrom, bTo] = windows[bestInterval].span;
      offer(`Use the hull (${axis(from, to)})`, from, to, "ipls-use-hull");
      offer(`Use the best single interval (${axis(bFrom, bTo)})`, bFrom, bTo, "ipls-use-best");
      note.textContent = `The chosen intervals are not adjacent, but the page's window is one range: the hull spans them and every variable between them (excluding variables in between is up to you, under Exclude); the best single interval is the one interval with the lowest RMSECV.`;
    }
    // The table: every interval.
    const table = $("ipls-table");
    table.replaceChildren();
    const head = table.createTHead().insertRow();
    for (const text of ["Interval", "Range", "Variables", "LV", `RMSECV${unit ? ` (${m.unit})` : ""}`, "Chosen"]) {
      const th = document.createElement("th");
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    windows.forEach((w, k) => {
      const row = body.insertRow();
      if (r.selected.has(k)) row.className = "selected";
      for (const text of [String(k + 1), axis(...w.span), String(w.columns), best[k].index >= 0 ? String(components[best[k].index]) : "–", fixed(best[k].value), r.selected.has(k) ? "yes" : ""]) row.insertCell().textContent = text;
    });
    $("chart-ipls").setAttribute(
      "aria-label",
      `Bar chart: the lowest RMSECV of each of ${windows.length} intervals along the ${m.axisLabel.toLowerCase()}; chosen: ${chosen.map((k) => `interval ${k + 1}`).join(", ")}. The table below lists every interval.`,
    );
    $("ipls-detail").textContent = "Tap a bar for its numbers.";
    iplsChart.render();
  }

  function describeInterval(k) {
    const r = results.intervals;
    const w = r.data.windows[k];
    const best = lowest(w.rmsecv);
    const unit = r.model.unit ? ` ${r.model.unit}` : "";
    $("ipls-detail").textContent =
      `Interval ${k + 1}: ${Math.min(...w.span)}–${Math.max(...w.span)}${r.model.axisUnit ? ` ${r.model.axisUnit}` : ""}, ${w.columns} variables; ` +
      (best.index >= 0 ? `lowest RMSECV ${fixed(best.value)}${unit} with ${r.data.components[best.index]} LV.` : "no count could be fitted.");
  }

  function renderGrid() {
    const r = results.grid;
    $("grid-result").hidden = !r;
    if (!r) return;
    const m = r.model;
    const unit = m.unit ? ` (${m.unit})` : "";
    const rows = r.candidates.map((c, k) => {
      const mine = r.data.results.filter((row) => row.recipe === k);
      const scores = mine.map((row) => (row.status === "passed" ? row.score : NaN));
      const best = lowest(scores);
      return { candidate: c, lv: best.index >= 0 ? mine[best.index].components : null, rmsecv: best.value, failed: best.index < 0 ? mine.find((row) => row.errorMessage)?.errorMessage : null };
    });
    const winner = lowest(rows.map((row) => row.rmsecv)).index;
    const table = $("grid-table");
    table.replaceChildren();
    const head = table.createTHead().insertRow();
    for (const text of ["Preprocessing", "LV (lowest RMSECV)", `RMSECV${unit}`, ""]) {
      const th = document.createElement("th");
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    rows.forEach((row, k) => {
      const tr = body.insertRow();
      tr.dataset.token = row.candidate.token;
      if (k === winner) tr.className = "selected";
      const inUse = shown?.preprocess === row.candidate.token;
      tr.insertCell().textContent = `${row.candidate.label}${inUse ? " (in use)" : ""}${k === winner ? " · lowest" : ""}`;
      tr.insertCell().textContent = row.lv === null ? "–" : String(row.lv);
      tr.insertCell().textContent = row.failed ? `failed: ${row.failed}` : fixed(row.rmsecv);
      const cell = tr.insertCell();
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Apply";
      button.setAttribute("aria-label", `Apply ${row.candidate.label}`);
      button.disabled = stale("grid") || inUse || row.lv === null;
      button.addEventListener("click", () => usePreprocess(row.candidate.token));
      cell.append(button);
    });
    $("grid-text").textContent =
      `Calibration cross-validation only, on the same folds for every chain, with 1–${m.maxComponents} LV each; ` +
      `the lowest RMSECV of each chain and its count, as the page's "Lowest RMSECV" would choose them. Apply sets the preprocessing above (the latent variables keep their setting). ` +
      `Choosing the lowest of several is optimistic. ${seconds(r.ms)} in a worker.`;
  }

  const RENDER = { permutation: renderPermutation, intervals: renderIntervals, grid: renderGrid };

  function render(kind) {
    const kinds = kind ? [kind] : Object.keys(RENDER);
    for (const k of kinds) {
      RENDER[k]();
      const isStale = stale(k);
      blocks[k].box.classList.toggle("stale", isStale);
      $(`${blocks[k].box.id}-stale`).textContent = staleNote(k);
      $(`${blocks[k].box.id}-stale`).hidden = !isStale;
    }
    renderCode();
  }

  function renderCode() {
    const model = shown;
    for (const [kind, id] of [["permutation", "perm-code"], ["intervals", "ipls-code"], ["grid", "grid-code"]]) {
      $(id).textContent = results[kind]?.code ?? (model ? "Run the check to see its code." : "");
    }
  }

  /** The model on screen changed (or was drawn again): mark results stale, describe the model. */
  let shownKey;
  function refresh() {
    const model = (shown = current());
    // Drawn again with the same model (a selection, the theme): repaint the charts only.
    if (model?.key === shownKey) {
      if (results.permutation) permChart.render();
      if (results.intervals) iplsChart.render();
      return;
    }
    shownKey = model?.key;
    $("checks-model").textContent = model
      ? `Checks the model on screen: ${model.text}; ${model.rows} calibration ${model.rows === 1 ? model.noun : model.nouns}${model.lvAuto ? " (latent variables: lowest RMSECV)" : ""}.`
      : "";
    if (!running) busy(false);
    render();
  }

  // ------------------------------------------------------------ controls

  // A check that cannot even start (the model's rows cannot be read) says why.
  const guarded = (kind, run) => () => {
    try {
      run();
    } catch (error) {
      blocks[kind].status.className = "code-status fail";
      blocks[kind].status.textContent = `The check could not start: ${error.code ? `${error.code}: ` : ""}${error.message}`;
    }
  };
  blocks.permutation.run.addEventListener("click", guarded("permutation", runPermutation));
  blocks.intervals.run.addEventListener("click", guarded("intervals", runIntervals));
  blocks.grid.run.addEventListener("click", guarded("grid", runGrid));
  for (const block of Object.values(blocks)) block.stop.addEventListener("click", stop);
  for (const [button, code] of [["perm-copy", "perm-code"], ["ipls-copy", "ipls-code"], ["grid-copy", "grid-code"]]) {
    $(button).addEventListener("click", async () => {
      const status = $(button).nextElementSibling;
      try {
        await navigator.clipboard.writeText($(code).textContent);
        status.textContent = "Copied.";
      } catch {
        status.textContent = "Copying is blocked here; select the code and copy it by hand.";
      }
    });
  }
  // Redraw when the card opens (a closed card's charts have no size).
  $("checks-panel").addEventListener("toggle", () => {
    if ($("checks-panel").open) render();
  });

  // For the page checks (tools/check_page.mjs).
  globalThis.patworksModelChecks = {
    running: () => running?.kind ?? null,
    results: () => structuredClone(Object.fromEntries(Object.entries(results).map(([k, r]) => [k, r && { data: r.data, key: r.model.key, ms: r.ms, stale: stale(k) }]))),
    lastSent: () => structuredClone(lastSent),
  };
  refresh();
  return { refresh, stop };
}

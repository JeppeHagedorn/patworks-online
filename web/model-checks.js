// The Model checks card: model-selection tools of patworks.js run on the
// model on screen, from the page.
//
//   Permutation test   pw.permutationTest of the page's pipeline template
//   Interval PLS       pw.intervalPLSSearch (or multiIntervalPLSSearch,
//                      forward) with the page's preprocessing
//   Compare            a few preprocessing chains with PLS and PCR and every
//                      count of components: a leaderboard with its curves, and
//                      "Use candidate" (PATworks' Compare window)
//
// app.js gives the model on screen as public-API pieces (checkedModel():
// its calibration rows only, its template, folds and code); every check runs
// in model-checks-worker.js, one at a time, so the page stays usable and
// Stop ends a run by terminating the worker. Nothing here reads a test row:
// the page never even posts one (these checks are allowed in blind mode).
// A result belongs to the model it was run on (its key): when the model on
// screen changes, the result is kept but marked stale, and what it offers
// to apply is disabled until it is run again (and while a newer fit of the
// page is pending). Results keep a summary of that model, not its rows.

import * as core from "./fit-core.js";
import { Chart, marker, padded } from "./plot.js";
import { VAN_DER_VOET, leaderboard, plainWords } from "./analysis.js";
import { planOf } from "./contract.js";
import { afterPress } from "./press.js";

export const PERMUTATION_SEED = 2300; // patworks.js's default, shown on the page
const MAX_INTERVALS = 3; // forward combination: at most this many windows
// Whole groups are shuffled only from 7 groups on: 7! = 5040 orders (6! = 720 is
// under 1000), so the test can resolve p down to 1/1000 and below.
export const MIN_GROUPS_EXCHANGED = 7;
const factorial = (k) => (k <= 1 ? 1 : k * factorial(k - 1));

const $ = (id) => document.getElementById(id);
const fixed = (value, digits = 4) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
/** As `fixed`, with a true minus sign (for values that may be negative). */
const minusFixed = (value) => fixed(value).replace(/^-/, "−");
const signedFixed = (value) => (Number.isFinite(value) ? `${value < 0 ? "−" : "+"}${Math.abs(value).toFixed(4)}` : "–");
/** An RPD: two decimals, ∞ for a zero error. */
const rpdText = (value) => (value === Infinity ? "∞" : fixed(value, 2));
const range = (from, to) => (to < from ? [to, from] : [from, to]);
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;

/** Model step (without its count) as code: pw.pls({ components, ... }) or pw.pcr(...), with `components` as given. */
function modelCode(step, components) {
  const name = { pls1: "pls", pcr: "pcr" }[step.op] ?? step.op;
  const options = Object.entries(step)
    .filter(([key]) => !["op", "version", "center", "components"].includes(key))
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `pw.${name}({ ${[`components${components === "components" ? "" : `: ${components}`}`, ...options].join(", ")} })`;
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What a result keeps of the model it was run on (no rows, no template). */
function summary(model) {
  const keep = ["studyKey", "key", "gridKey", "text", "noun", "nouns", "unit", "axisUnit", "axisLabel", "from", "to", "preprocess", "raw", "recipe", "algorithm", "model", "comp", "lv", "lvAuto", "lvRule", "lvKept", "lvRecipe", "maxComponents", "rmsecv", "rmsecvRow"];
  // With batches: the unit of the errors and whether the folds keep them whole.
  const batches = model.batches && { unit: model.batches.unit, unitText: model.batches.unitText, whole: model.batches.whole };
  return { ...Object.fromEntries(keep.map((name) => [name, model[name]])), batches, excludedRanges: Boolean(model.keptRanges) };
}

/**
 * Library warnings in the page's terms: the advice to use
 * { method: "groups" } is replaced by the page's own setting for it.
 */
function pageWarnings(warnings) {
  return warnings.map((text) => {
    const spread = /^(\d+) of (\d+) groups \(([^)]*)\) have rows in more than one fold/.exec(text);
    return spread
      ? `${spread[1]} of ${spread[2]} groups (${spread[3]}) have rows in more than one fold: this cross-validation does not keep batches whole, so these statistics are optimistic for new groups.`
      : text;
  });
}

/** The lowest finite value of a list and its first position (ties keep the earlier one). */
function lowest(values) {
  let best = -1;
  values.forEach((v, k) => {
    if (Number.isFinite(v) && (best < 0 || v < values[best])) best = k;
  });
  return best < 0 ? { index: -1, value: NaN } : { index: best, value: values[best] };
}

export function attachModelChecks({ current, setWindow, useCandidate, candidates, models, download, csvCell }) {
  let worker = null;
  let running = null; // { kind, id, started, timer, model }
  let jobs = 0;
  let lastSent = null; // what the last job was given (ids and roles), for the page checks
  let shown = null; // the model on screen, as current() last gave it (refresh())
  const results = { permutation: null, intervals: null, grid: null }; // { model: summary(), data, ms, code, ... }
  // status: announced (start and end of a run); progress: the running count, not announced.
  const blocks = {
    permutation: { run: $("perm-run"), stop: $("perm-stop"), status: $("perm-status"), progress: $("perm-progress"), box: $("check-perm"), name: "permutation test" },
    intervals: { run: $("ipls-run"), stop: $("ipls-stop"), status: $("ipls-status"), progress: $("ipls-progress"), box: $("check-ipls"), name: "interval PLS" },
    grid: { run: $("grid-run"), stop: $("grid-stop"), status: $("grid-status"), progress: $("grid-progress"), box: $("check-grid"), name: "comparison" },
  };
  let partial = []; // the comparison's finished candidates, so that Stop keeps them
  let selected = null; // the selected candidate, "token|model" (nothing is selected until the person does)
  let hovered = null; // the candidate under the pointer
  let rechooseByHand = false; // the user's choice for a count set by hand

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

  const gridCharts = Object.fromEntries(
    ["pls", "pcr"].map((kind) => [
      kind,
      new Chart($(`chart-grid-${kind}`), {
        integerX: true,
        xLabel: kind === "pls" ? "Latent variables" : "Principal components",
        yLabel: () => `RMSECV${results.grid?.model.unit ? ` (${results.grid.model.unit})` : ""}`,
        margin: { left: 52, right: 36, top: 12, bottom: 42 },
        draw: (ctx, chart) => drawCurves(kind, ctx, chart),
        overlay: (ctx, chart) => labelCurves(kind, ctx, chart),
        onMove: (position) => hoverCurve(position.inside ? nearestCurve(kind, position) : null),
        onLeave: () => hoverCurve(null),
        onClick: (position) => {
          const row = nearestCurve(kind, position);
          if (row) selectCandidate(row.index);
        },
      }),
    ]),
  );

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
    // Every row equal, as the bars.
    const whole = r.model.rmsecvRow;
    const top = Math.max(whole || 0, ...best.map((b) => (Number.isFinite(b.value) ? b.value : 0)));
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
    if (Number.isFinite(whole)) {
      const y = Math.round(chart.sy(whole)) + 0.5;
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
      const mine = worker;
      worker.onmessage = afterPress(onMessage);
      worker.onerror = afterPress(
        (event) => {
          if (worker !== mine) return; // (stopped meanwhile)
          // A worker that failed (it could not load, or crashed) is not reused.
          worker.terminate();
          worker = null;
          finish("failed", { message: event.message || "The checks' worker could not start (model-checks-worker.js did not load)." });
        },
        (event) => event.preventDefault?.(),
      );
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
    // (The candidates of the comparison do not fill gaps: they get the spectra as the page filled them.)
    const data = { ...(kind === "grid" ? model.complete : model.calibration) };
    lastSent = { kind, ids: [...data.ids], roles: [...data.roles] };
    running = { kind, id, started: performance.now(), model: summary(model), code, extra, timer: null, done: 0, total: 0 };
    const block = blocks[kind];
    block.status.className = "code-status";
    block.status.textContent = `Running the ${block.name}…`;
    const tick = () => {
      if (!running || running.id !== id) return;
      const ms = performance.now() - running.started;
      const left = running.done ? ((running.total - running.done) * ms) / running.done : NaN;
      block.progress.textContent = running.total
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
    if (message.type === "part") {
      partial[message.index] = message.row;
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
    block.progress.textContent = "";
    block.status.className = "code-status";
    // A stopped comparison keeps the candidates it finished; the others are "not run".
    const kept = outcome === "stopped" && job.kind === "grid" ? partial.filter(Boolean).length : 0;
    if (kept) {
      const ms = performance.now() - job.started;
      results.grid = { model: job.model, data: { candidates: partial, rows: job.model.rows }, ms, code: job.code, ...job.extra };
      block.status.textContent = `Stopped after ${seconds(ms)}${message?.reason ? ` (${message.reason})` : ""}; the ${kept} finished of ${partial.length} candidates are shown.`;
    } else if (outcome === "done") {
      results[job.kind] = { model: job.model, data: message.result, ms: message.ms, code: job.code, ...job.extra };
      block.status.textContent = `Done in ${seconds(message.ms)}.`;
    } else if (outcome === "stopped") {
      block.status.textContent = `Stopped after ${seconds(performance.now() - job.started)}${message?.reason ? ` (${message.reason})` : ""}; ${results[job.kind] ? "the result below is from an earlier run." : "no result."}`;
    } else {
      block.status.className = "code-status fail";
      block.status.textContent = `The check failed: ${message.message}`;
    }
    busy(false);
    render(job.kind);
  }

  function stop(reason) {
    if (!running) return;
    worker?.terminate();
    worker = null;
    finish("stopped", { reason: typeof reason === "string" ? reason : null });
  }

  // ------------------------------------------------------------ runs

  /** Whether the page's rule chose the count (the lowest RMSECV or van der Voet). */
  const chosenByRule = (model) => Boolean(model?.lvAuto || model?.lvRule === "vandervoet");
  /** Whether the shuffles choose the count again: always when the page chose it, else the user's choice. */
  const rechoosing = (model) => chosenByRule(model) || Boolean(model && rechooseByHand);

  /**
   * The unit of the errors in the generated code. Every batch equal: `weights`
   * for the cross-validation, whose curve and lowest count are then in that
   * unit. The mean of the batches' errors: a function of the predictions.
   */
  const unitLines = (model) =>
    ({
      batch: [
        `// Every batch equal: a row weighs 1 / (rows of its batch), so the pooled error is the equal-batch one.`,
        `const rowsOf = new Map();`,
        `for (const g of cal.groups) rowsOf.set(g, (rowsOf.get(g) ?? 0) + 1);`,
        `const weights = cal.groups.map((g) => 1 / rowsOf.get(g));`,
      ],
      mean: [
        `// The mean of the batches' root mean squared errors, for every count of a cross-validation.`,
        `const meanOfBatches = async (cv, d) => Promise.all(cv.outOfFold.map(async (values) => (await pw.evaluate(d, { ids: d.ids, values }, { by: "group" })).rmseByGroup.meanGroup));`,
      ],
    })[model.batches?.unit] ?? [];
  const cvIn = (model) => (model.batches?.unit === "batch" ? `{ ...${model.cvCode}, weights }` : model.cvCode);
  /** What every check's code starts with: the data, the folds' design, the unit. */
  const opening = (model, unit = true, prelude = model.prelude) => [...prelude, ...model.designCode, ...(unit ? unitLines(model) : [])];

  function runPermutation() {
    const model = (shown = current());
    if (!model) return;
    const count = Number($("perm-count").value);
    const rechoose = rechoosing(model);
    const voet = model.lvRule === "vandervoet";
    const components = Array.from({ length: model.maxComponents }, (_, k) => k + 1);
    // Groups (batches) are shuffled whole when they are of equal size (the API cannot exchange
    // groups of different sizes) and there are at least MIN_GROUPS_EXCHANGED of them: k groups
    // have only k! orders, so a test that keeps them together cannot give p below about 1/k!.
    const data = model.calibration;
    const sizes = new Map();
    for (const g of data.groups ?? []) sizes.set(g, (sizes.get(g) ?? 0) + 1);
    const equalSizes = sizes.size > 1 && new Set(sizes.values()).size === 1;
    const groups = equalSizes && sizes.size >= MIN_GROUPS_EXCHANGED;
    const options = `numPermutations: ${count}, seed: ${PERMUTATION_SEED}${groups ? ", groups: true" : ""}`;
    const largest = [...model.modelPreCode, modelCode(model.modelStep, rechoose ? model.maxComponents : model.lv)].join(", ");
    const code = [
      `// Permutation test of the model on screen: calibration rows only (no test row is read).`,
      ...opening(model),
      ``,
      ...(model.batches?.unit === "mean"
        ? [
            rechoose
              ? `// Every shuffle chooses the count again as the page does: the lowest mean of the batches' errors of 1-${model.maxComponents} ${model.comp} (ties: fewer).`
              : `// The same count in every shuffle.`,
            `const meanRmsecv = async (d) => {`,
            `  const curve = await meanOfBatches(await pw.crossValidate(pw.pipeline(${largest}), d, ${model.cvCode}), d);`,
            `  return { score: ${rechoose ? "Math.min(...curve)" : `curve[${model.lv - 1}]`}, scoring: "rmse" };`,
            `};`,
            `const perm = await pw.permutationTest(meanRmsecv, cal, { ${options} });`,
          ]
        : voet
        ? [
            ...voetCode(model),
            `// Every shuffle chooses the count again by that rule, from 1-${model.maxComponents} ${model.comp}.`,
            `const chosenRmsecv = async (d) => {`,
            `  const cv = await pw.crossValidate(pw.pipeline(${largest}), d, ${cvIn(model)});`,
            `  return { score: cv.rmsecv[(await vanDerVoet(cv, d)) - 1], scoring: "rmse" };`,
            `};`,
            `const perm = await pw.permutationTest(chosenRmsecv, cal, { ${options} });`,
          ]
        : rechoose
        ? [
            `// Every shuffle chooses the count again as the page does: the lowest RMSECV of 1-${model.maxComponents} ${model.comp} (ties: fewer).`,
            `const lowestRmsecv = async (d) => {`,
            `  const search = await pw.gridSearch(({ components }) => pw.pipeline(${[...model.modelPreCode, modelCode(model.modelStep, "components")].join(", ")}), pw.parameterGrid({ components: [${components.join(", ")}] }), d, { ...${model.cvCode}${model.batches?.unit === "batch" ? ", weights" : ""}, refit: false });`,
            `  return { score: search.bestScore, scoring: search.scoring };`,
            `};`,
            `const perm = await pw.permutationTest(lowestRmsecv, cal, { ${options} });`,
          ]
        : [`const template = ${model.templateCode};`, `const perm = await pw.permutationTest(template, cal, { cv: ${cvIn(model)}, ${options} });`]),
      `console.log({ rmsecv: perm.observedStatistic, pValue: perm.pValue, extremeCount: perm.extremeCount, numPermutations: perm.numPermutations });`,
    ].join("\n");
    start(
      "permutation",
      { steps: model.template.steps, pre: model.modelPre, model: model.modelStep, components, rechoose, rule: voet ? "vandervoet" : "auto", groups, cv: model.cv, batches: model.batches, numPermutations: count, seed: PERMUTATION_SEED },
      model,
      code,
      { unit: "shuffles", groupNames: sizes.size, groupName: data.groupName, equalSizes },
    );
  }

  /** Why interval PLS does not take the steps of a recipe (contract.js says which), or null. */
  function noIntervals(model) {
    if (model.gapsBack) return "interval PLS takes complete spectra, and the first step of this recipe fills the gaps itself.";
    for (const [k, step] of model.pre.entries()) {
      const { refusal } = planOf([step], "intervalPLSSearch");
      // (A step that could leave variables out, and leaves out none, is taken.)
      if (!refusal || (refusal.by === "engine" && !model.fewer)) continue;
      if (refusal.reason === "features") return "interval PLS compares intervals of the spectra, and the steps of this recipe compute features from them.";
      if (refusal.reason === "columns") return "interval PLS compares intervals of the whole window, and the steps of this recipe keep only some of its variables.";
      return `interval PLS cannot take step ${k + 1} (${step.op}) of this recipe.`;
    }
    return null;
  }

  function runIntervals() {
    const model = (shown = current());
    if (!model) return;
    const why = model.recipe ? noIntervals(model) : null;
    if (why) {
      const { status } = blocks.intervals;
      status.className = "code-status";
      status.textContent = `Not for this model: ${why}`;
      return;
    }
    const count = Number($("ipls-count").value);
    const mode = $("ipls-mode").value;
    const width = Math.ceil(model.calibration.cols / count);
    const components = Array.from({ length: model.maxComponents }, (_, k) => k + 1);
    // (Only the PLS of a recipe scales its variables; the page's own does not.)
    const scale = model.modelStep.op === "pls1" && model.modelStep.scale === true;
    const excluded = model.excludedFeatures.length
      ? [
          `// The excluded variables of the window, left out of every interval (after the preprocessing, as in the model).`,
          `const kept = ${JSON.stringify(model.keptRanges)};`,
          `const excludedFeatures = [...cal.axis.keys()].filter((j) => !kept.some(([lo, hi]) => cal.axis[j] >= lo && cal.axis[j] <= hi));`,
        ]
      : [];
    const options = `width: ${width}, components: [${components.join(", ")}], steps: [${model.preCode.join(", ")}]${scale ? ", scale: true" : ""}, ...${model.cvCode}${excluded.length ? ", excludedFeatures" : ""}, refit: false`;
    const code = [
      `// Interval PLS on the calibration rows of the model on screen (no test row is read).${model.batches ? " Every row equal." : ""}`,
      ...opening(model, false),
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
      { pre: model.pre, ...(scale ? { scale } : {}), cv: model.cv, width, components, excludedFeatures: model.excludedFeatures, mode, maxIntervals: MAX_INTERVALS },
      model,
      code,
      { mode, count },
    );
  }

  /** The van der Voet rule in the generated code, for `d` (a dataset) and its cross-validation. */
  const voetCode = (model) => (model.batches?.unit === "batch" ? EQUAL_BATCH_VOET_CODE : VOET_CODE);
  // Every batch equal: the errors scaled to their batch's share (PATworks' rule gives every row the same weight).
  const EQUAL_BATCH_VOET_CODE = [
    `// The van der Voet rule with every batch equal: the fewest components whose cross-validation errors, each scaled to its`,
    `// batch's share, are not significantly larger than at the lowest RMSECV (one-sided sign-flip test, 1999 patterns, seed ${VAN_DER_VOET.seed});`,
    `// rows of one batch keep one sign.`,
    `const share = (values) => Array.from(values, (v, i) => v * Math.sqrt((weights[i] * cal.rows) / rowsOf.size));`,
    `const vanDerVoet = async (cv, d) => {`,
    `  for (let k = 1; rowsOf.size > 1 && k < cv.bestComponents; k++) {`,
    `    const test = await pw.randomizationTest(share(d.y), share(cv.outOfFold[k - 1]), share(cv.outOfFold[cv.bestComponents - 1]), { ...(rowsOf.size < d.rows ? { groups: d.groups } : {}), tail: "left" });`,
    `    if (test.pValue >= ${VAN_DER_VOET.alpha}) return k;`,
    `  }`,
    `  return cv.bestComponents;`,
    `};`,
  ];
  const VOET_CODE = [
    `// The van der Voet rule: the fewest components whose cross-validation errors are not significantly larger than at the`,
    `// lowest RMSECV (one-sided sign-flip test, 1999 patterns, seed ${VAN_DER_VOET.seed}); rows of one group keep one sign.`,
    `const vanDerVoet = async (cv, d) => {`,
    `  const units = d.groups ? new Set(d.groups).size : d.rows;`,
    `  for (let k = 1; units > 1 && k < cv.bestComponents; k++) {`,
    `    const test = await pw.randomizationTest(d.y, cv.outOfFold[k - 1], cv.outOfFold[cv.bestComponents - 1], { ...(units < d.rows ? { groups: d.groups } : {}), tail: "left" });`,
    `    if (test.pValue >= ${VAN_DER_VOET.alpha}) return k;`,
    `  }`,
    `  return cv.bestComponents;`,
    `};`,
  ];

  /** The rule chosen in the card: "auto" (lowest RMSECV) or "vandervoet" (which the mean of the batches' errors does not have). */
  const rule = () => (results.grid?.model.batches?.unit === "mean" ? "auto" : $("grid-rule").value);

  function runGrid() {
    const model = (shown = current());
    if (!model) return;
    const chains = candidates();
    const kinds = models().filter((m) => $(`grid-${m.kind}`).checked);
    if (!kinds.length) {
      blocks.grid.status.className = "code-status fail";
      blocks.grid.status.textContent = "Compare at least one model: tick PLS or PCR.";
      return;
    }
    const mean = model.batches?.unit === "mean";
    // Each preprocessing with every model, PLS first.
    const list = kinds.flatMap((m, k) => chains.map((c, j) => ({ token: c.token, label: c.label, model: m.kind, name: m.name, comp: m.comp, job: { recipe: j, model: k } })));
    const code = [
      `// Preprocessing and models compared on the calibration rows of the model on screen (no test row is read).`,
      ...opening(model, true, model.completePrelude ?? undefined),
      ``,
      `const recipes = [`,
      ...chains.map((c) => `  [${JSON.stringify(c.label)}, [${c.code.join(", ")}]],`),
      `];`,
      `const models = [${kinds.map((m) => `[${JSON.stringify(m.name)}, ${m.code(m.maxComponents)}]`).join(", ")}];`,
      ...(mean ? [] : voetCode(model)),
      ...(kinds.some((m) => m.kind === "pcr")
        ? [
            `// PCR cannot have more components than the rank of its smallest training fold: it is then compared up to that rank.`,
            `const crossValidate = async (steps, step) => {`,
            `  const run = (model) => pw.crossValidate(pw.pipeline(...steps, model), cal, ${cvIn(model)});`,
            `  try {`,
            `    return await run(step);`,
            `  } catch (error) {`,
            `    const rank = step.op === "pcr" ? Number(/numerical rank \\((\\d+)\\)/.exec(error.message)?.[1]) : NaN;`,
            `    if (!(rank < step.components)) throw error;`,
            `    return run({ ...step, components: rank });`,
            `  }`,
            `};`,
          ]
        : [`const crossValidate = (steps, step) => pw.crossValidate(pw.pipeline(...steps, step), cal, ${cvIn(model)});`]),
      `const board = [];`,
      `for (const [model, step] of models) {`,
      `  for (const [recipe, steps] of recipes) {`,
      `    try {`,
      `      const cv = await crossValidate(steps, step);`,
      ...(mean ? [`      const rmsecv = await meanOfBatches(cv, cal);`] : []),
      `      for (const [rule, components] of [["lowest RMSECV", ${mean ? "rmsecv.indexOf(Math.min(...rmsecv)) + 1" : "cv.bestComponents"}]${mean ? "" : `, ["van der Voet", await vanDerVoet(cv, cal)]`}]) {`,
      `        const s = (await pw.regressionStatistics(cal.y, cv.outOfFold[components - 1])).summary[0];`,
      `        board.push({ rule, recipe, model, components, rmsecv: ${mean ? "rmsecv" : "cv.rmsecv"}[components - 1], ${model.batches && model.batches.unit !== "row" ? "rmsecEveryRowEqual" : "rmsec"}: cv.rmsec[components - 1], r2cv: s.r2, biasCv: s.bias, referenceSD: s.referenceSD, rpdcv: s.rpd });`,
      `      }`,
      `    } catch (error) {`,
      `      board.push({ recipe, model, status: error.message });`,
      `    }`,
      `  }`,
      `}`,
      `board.sort((a, b) => (a.rule ?? "~").localeCompare(b.rule ?? "~") || a.rmsecv - b.rmsecv);`,
      `console.table(board);`,
    ].join("\n");
    partial = list.map(() => null);
    start(
      "grid",
      { candidates: list.map((c) => c.job), recipes: chains.map((c) => c.steps), models: kinds.map((m) => m.step), cv: model.cv, batches: model.batches },
      model,
      code,
      { candidates: list, most: kinds[0].maxComponents, unit: "candidates" },
    );
  }

  // ------------------------------------------------------------ results

  // The comparison of preprocessing does not depend on the preprocessing or the count in use. The permutation
  // test also depends on how the count was chosen (its shuffles choose it that way), interval PLS does not.
  const ruleKey = (model) => (model && chosenByRule(model) ? model.lvRule : "fixed");
  const keyOf = (kind, model) => (kind === "grid" ? model?.gridKey : kind === "permutation" && model ? `${model.key}|${ruleKey(model)}` : model?.key);
  const ruleText = (model) => ({ auto: "by the lowest RMSECV", vandervoet: "by the van der Voet rule" })[ruleKey(model)] ?? (model?.lvKept ? "as in the log" : "by hand");
  const stale = (kind) => Boolean(results[kind] && keyOf(kind, results[kind].model) !== keyOf(kind, shown));
  // Nothing may be applied from a stale result, nor while the page refits newer settings.
  const frozen = (kind) => stale(kind) || Boolean(shown?.pending);

  const otherRule = (r) => `Stale: computed for ${r.model.text} with the count chosen ${ruleText(r.model)}; it is now chosen ${ruleText(shown)}, so the shuffles would differ. Run the check again.`;
  const otherModel = (r) => `Stale: computed for ${r.model.text}. The model on screen has changed since; run the check again.`;
  const REFITTING = "The settings changed and the model is being refitted: applying waits for it.";
  function staleNote(kind) {
    const r = results[kind];
    // The same model and count, chosen another way.
    if (stale(kind) && r.model.key === shown?.key && kind === "permutation") return otherRule(r);
    if (stale(kind)) return otherModel(r);
    if (r && shown?.pending) return REFITTING;
    return "";
  }

  function renderPermutation() {
    const r = results.permutation;
    $("perm-result").hidden = !r;
    if (!r) return;
    const { pValue, observedStatistic, nullStatistics, extremeCount, numPermutations, seed, warnings } = r.data;
    const m = r.model;
    const finite = nullStatistics.filter(Number.isFinite);
    const least = core.least(finite);
    const unit = m.unit ? ` ${m.unit}` : "";
    const smallest = 1 / (numPermutations + 1);
    const reading =
      extremeCount === 0
        ? `None of the ${numPermutations} models fitted to shuffled reference values reached an RMSECV as low as the real one (the lowest was ${fixed(least)}${unit}), so p is the smallest ${numPermutations} shuffles can give: the model's cross-validated accuracy is very unlikely to come from chance correlation.`
        : pValue <= 0.05
          ? `${extremeCount} of the ${numPermutations} models fitted to shuffled reference values did at least as well as the real one: chance alone rarely gives an RMSECV this low.`
          : `${extremeCount} of the ${numPermutations} models fitted to shuffled reference values did at least as well as the real one: the model does not clearly beat chance correlation.`;
    const statistic = r.data.rule === "vandervoet"
      ? `the RMSECV at the count the van der Voet rule chooses from 1–${m.maxComponents} ${m.comp}, chosen again in every shuffle (${r.data.observedComponents} ${m.comp} with the real responses)`
      : r.data.rechoose
      ? `the lowest RMSECV of 1–${m.maxComponents} ${m.comp}, the count chosen again in every shuffle as "Lowest RMSECV" does (${r.data.observedComponents} ${m.comp} with the real responses${m.lvAuto ? "" : `; the model shown uses ${m.lv} ${m.comp}, RMSECV ${fixed(m.rmsecv)}${unit}`})`
      : `the RMSECV of the model with ${m.lv} ${m.comp}, the same count in every shuffle (this tests that one model; if its count was picked from the RMSECV curve, choosing it again in every shuffle is the honest test)`;
    const shuffled = r.data.groups
      ? `whole groups (${r.groupName ?? "group"}: ${plural(r.data.numPermutationUnits, "group")} of equal size) are shuffled, so replicates stay together`
      : r.groupNames > 1 && !r.equalSizes
        ? `rows are shuffled one by one, because the groups (${r.groupName ?? "group"}) differ in size and only groups of equal size can be exchanged whole, so replicates within a group make p optimistic`
        : r.groupNames > 1
          ? `rows are shuffled one by one, because there are only ${r.groupNames} groups (${r.groupName ?? "group"}): ${r.groupNames} groups have ${factorial(r.groupNames)} orders, so a test that keeps them together cannot give p below about 1/${factorial(r.groupNames)} (whole groups are shuffled from ${MIN_GROUPS_EXCHANGED} groups on); replicates within a group make this p optimistic`
          : "rows are shuffled one by one";
    $("perm-text").textContent =
      `Calibration cross-validation only${m.batches ? `, ${m.batches.unitText}` : ""}. Real responses: ${fixed(observedStatistic)}${unit}; ` +
      `p = (1 + ${extremeCount}) / (1 + ${numPermutations}) = ${pValue.toPrecision(3)}` +
      `${extremeCount === 0 ? ` (the smallest possible, 1/${numPermutations + 1} = ${smallest.toPrecision(3)})` : ""}. ${reading} ` +
      `Statistic: ${statistic}. ${plural(r.data.rows, `calibration ${m.noun}`, `calibration ${m.nouns}`)}, the folds of the model, seed ${seed}; ${shuffled}; ${seconds(r.ms)} in a worker.` +
      (warnings.length ? ` ${pageWarnings(warnings).join(" ")}` : "");
    $("chart-perm").setAttribute(
      "aria-label",
      `Histogram of the RMSECV of ${numPermutations} models fitted to shuffled reference values, from ${fixed(least)} to ${fixed(core.greatest(finite))}, with the real RMSECV ${fixed(observedStatistic)} marked.`,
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
      `Calibration cross-validation only${m.batches ? ", every row equal (interval PLS has no other unit)" : ""}. ${what}; the whole window gives ${fixed(m.rmsecvRow)}${unit} with ${m.lv} ${m.comp} (dashed line)` +
      (m.model === "pcr" ? `, with the ${m.recipe ? "recipe" : "page"}'s PCR model: interval PLS is PLS by definition, so the bars are PLS models and the line a PCR model. ` : m.algorithm ? `, with the recipe's own kind of PLS (${m.algorithm}): the bars are plain PLS models. ` : ". ") +
      `Bars: the lowest RMSECV of each interval over 1–${components[components.length - 1]} LV (the count above each bar). ` +
      `${windows.length} intervals of ${plural(r.data.width, "variable")} of ${axis(m.from, m.to)}, ${m.raw ? "no preprocessing" : "preprocessed over the whole window before each interval is cut"}; ` +
      `the best of many intervals is optimistic. ${seconds(r.ms)} in a worker.`;
    $("ipls-text").textContent += r.data.warnings.length ? ` ${pageWarnings(r.data.warnings).join(" ")}` : "";
    // What the page's window (one range) can take.
    const actions = $("ipls-actions");
    actions.replaceChildren();
    // Each button names the window the page will actually set (at least 10 variables), and
    // is disabled when that is the window asked for already.
    const offer = (label, from, to, id) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = id;
      const set = shown && !stale("intervals") ? shown.windowFor(from, to) : { from, to };
      const same = Boolean(shown) && set.from === shown.requestedWindow[0] && set.to === shown.requestedWindow[1];
      button.textContent = `${label} (${axis(set.from, set.to)})${same ? ": in use" : ""}`;
      button.disabled = frozen("intervals") || same;
      button.addEventListener("click", () => setWindow(set.from, set.to));
      actions.append(button);
    };
    const note = $("ipls-note");
    if (contiguous) {
      const [from, to] = bounds(chosen);
      offer("Use this window", from, to, "ipls-use");
      note.textContent = `Sets the window of the page, as typing it would (a window of fewer than 10 variables is widened about its centre, as there); the model is then refitted with the preprocessing on that window alone, so its RMSECV differs from the bar's.`;
    } else {
      const [from, to] = bounds(chosen);
      const [bFrom, bTo] = windows[bestInterval].span;
      offer("Use the hull", from, to, "ipls-use-hull");
      offer("Use the best single interval", bFrom, bTo, "ipls-use-best");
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
      `Interval ${k + 1}: ${Math.min(...w.span)}–${Math.max(...w.span)}${r.model.axisUnit ? ` ${r.model.axisUnit}` : ""}, ${plural(w.columns, "variable")}; ` +
      (best.index >= 0 ? `lowest RMSECV ${fixed(best.value)}${unit} with ${r.data.components[best.index]} LV.` : "no count could be fitted.");
  }

  const keyOfCandidate = (c) => `${c.token}|${c.model}`;
  /** The leaderboard rows under the rule in the card, each with its candidate. */
  function board() {
    const r = results.grid;
    return r ? leaderboard(r.data.candidates, rule()).map((row) => ({ ...row, candidate: r.candidates[row.index], result: r.data.candidates[row.index] })) : [];
  }
  const chosenRow = (rows = board()) => rows.find((row) => row.choice && keyOfCandidate(row.candidate) === selected) ?? null;
  /** Whether a row is the model on screen (same preprocessing, model and count). */
  const isInUse = (row) => Boolean(row?.choice && shown && !stale("grid") && shown.preprocess === row.candidate.token && shown.model === row.candidate.model && shown.lv === row.choice.components);
  const nameOf = (row) => `${row.candidate.label}, ${row.candidate.name}`;

  /** Select a candidate (its row, its curve) by index. */
  function selectCandidate(index) {
    const r = results.grid;
    if (!r?.data.candidates[index]?.choices) return;
    selected = keyOfCandidate(r.candidates[index]);
    renderGrid();
  }

  let gridRoom = null; // what the text under the leaderboard says, whatever the model on screen
  function renderGrid() {
    const r = results.grid;
    $("grid-result").hidden = !r;
    if (!r) return;
    const m = r.model;
    const rows = board();
    const chosen = chosenRow(rows);
    const table = $("grid-table");
    const focused = table.contains(document.activeElement) ? document.activeElement.closest("tr")?.dataset.index : null;
    table.replaceChildren();
    const head = table.createTHead().insertRow();
    for (const [text, title, words, below] of [
      ["#", "Rank by RMSECV; tap a number to select the candidate"], ["Preprocessing", "", true], ["Model", "", true], ["LV/PC", "Number of components the rule chose"], ["RMSECV", "", false, true],
      ["RMSEC", "Error of the fit to every calibration row", false, true], ["R²CV", "Of the pooled out-of-fold predictions"], ["Bias CV", "Mean of predicted minus reference", false, true],
      ["Reference SD", "Standard deviation of the calibration references", false, true], ["RPDCV", "Reference SD / RMSECV", false, "SD/RMSE"], ["Status", "", true],
    ]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      // The unit (or RPD's definition) on a line of its own, so the columns stay narrow.
      const second = below === true ? m.unit : below;
      if (second) {
        const small = document.createElement("span");
        small.className = "th-unit";
        small.textContent = ` (${second})`;
        th.append(small);
      }
      if (title) th.title = title;
      if (words) th.className = "text";
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const { candidate, choice } = row;
      const tr = body.insertRow();
      tr.dataset.index = String(row.index);
      tr.dataset.token = candidate.token;
      tr.dataset.model = candidate.model;
      const on = row === chosen;
      if (on) tr.className = "selected";
      const first = tr.insertCell();
      if (choice) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "row-id";
        button.textContent = String(row.rank);
        button.setAttribute("aria-pressed", String(on));
        button.setAttribute("aria-label", `Select ${row.rank}: ${nameOf(row)}`);
        first.append(button);
        tr.addEventListener("click", () => selectCandidate(row.index));
      } else {
        first.textContent = "–";
        tr.classList.add("not-done");
      }
      const label = tr.insertCell();
      label.className = "text recipe";
      const words = document.createElement("span");
      words.textContent = `${candidate.label}${isInUse(row) ? " (in use)" : ""}`;
      const room = document.createElement("div");
      room.className = "room note"; // (a fit can bring the model of this row on screen, or take it off)
      room.append(words);
      label.append(room);
      shown?.keepRoom(room, `${candidate.label} (in use)`);
      const kind = tr.insertCell();
      kind.className = "text";
      kind.textContent = candidate.name;
      for (const text of [
        choice ? `${choice.components} ${candidate.comp}` : "–", fixed(choice?.rmsecv), fixed(choice?.rmsec), minusFixed(choice?.r2cv), signedFixed(choice?.biasCv), fixed(choice?.referenceSD), rpdText(choice?.rpdcv),
      ]) tr.insertCell().textContent = text;
      const status = tr.insertCell();
      status.className = "text status";
      status.textContent = row.status === "failed" ? `failed: ${row.message}` : row.status;
    }
    if (focused != null) table.querySelector(`tr[data-index="${focused}"] button`)?.focus({ preventScroll: true });

    const use = $("grid-use");
    use.disabled = !chosen || frozen("grid") || isInUse(chosen);
    use.textContent = chosen ? `Use candidate ${chosen.rank}` : "Use candidate";
    $("grid-download").disabled = stale("grid");
    describeCandidate(chosen);

    const done = rows.filter((row) => row.choice).length;
    const failed = rows.filter((row) => row.status === "failed").length;
    const missing = rows.length - done - failed;
    const voet = rule() === "vandervoet";
    const tested = r.data.candidates.find((c) => c?.choices)?.choices.vandervoet?.test;
    const few = tested && tested.rule !== "lowest" && 2 ** -tested.units >= VAN_DER_VOET.alpha;
    const warnings = [...new Set(r.data.candidates.flatMap((c) => c?.warnings ?? []))];
    const inUse = shown && !stale("grid") ? `The model on screen: ${describeInUse(shown)}. ` : "";
    const about =
      `Calibration cross-validation only, on the same folds for every candidate, 1–${r.most} components each${m.excludedRanges ? ", without the excluded variables" : ""}. ` +
      (voet
        ? tested?.rule === "lowest"
          ? "The van der Voet rule needs two or more independent groups: the count is the one with the lowest RMSECV. "
          : `Count: the fewest whose cross-validation errors are not significantly larger than at that candidate's lowest RMSECV (van der Voet: one-sided sign-flip test, p ≥ ${VAN_DER_VOET.alpha}${tested?.grouped ? `, the rows of a group keep one sign, ${tested.units} groups` : ""}). ${few ? `With only ${tested.units} groups p cannot fall below ${VAN_DER_VOET.alpha}, so the rule always takes 1. ` : ""}`
        : "Count: the one with each candidate's lowest RMSECV. ") +
      (m.batches ? `RMSECV and RMSEC with ${{ batch: "every batch equal", row: "every row equal", mean: "the mean of the batches' errors" }[m.batches.unit]}${m.batches.unit === "row" ? "" : "; R²CV, bias, reference SD and RPDCV (over the RMSECV with every row equal) per row"}${m.batches.whole ? "; whole batches held out" : ""}. ` : "") +
      (m.batches?.unit === "mean" ? "The van der Voet rule has no form for the mean of batch errors. " : "") +
      `RMSEC is of the fit to every calibration row; R²CV, bias and RPDCV are of the pooled out-of-fold predictions. Choosing the lowest of ${rows.length} is optimistic. ` +
      `${missing ? `Stopped: ${done + failed} of ${rows.length} candidates were compared. ` : failed ? `${plural(failed, "candidate")} failed. ` : ""}${seconds(r.ms)} in a worker.` +
      (warnings.length ? ` ${pageWarnings(warnings).join(" ")}` : "");
    const box = $("grid-text").parentElement;
    if (gridRoom !== about) box.querySelectorAll("[data-room]").forEach((node) => node.remove());
    gridRoom = about;
    $("grid-text").textContent = inUse + about;
    if (inUse) shown.keepRoom(box, `The model on screen: ${describeInUse({ ...shown, lv: 10, comp: "PCs", lvAuto: false, lvRule: "vandervoet" })}. ${about}`);
    for (const kind of ["pls", "pcr"]) {
      const mine = rows.filter((row) => row.candidate.model === kind);
      $(`grid-${kind}-figure`).hidden = !mine.length;
      const drawn = mine.filter((row) => row.choice);
      $(`chart-grid-${kind}`).setAttribute(
        "aria-label",
        drawn.length
          ? `RMSECV against the number of components for ${plural(drawn.length, "preprocessing chain")} with ${kind.toUpperCase()}; the lowest is ${drawn[0].candidate.label}, ${fixed(drawn[0].choice.rmsecv)} with ${drawn[0].choice.components} ${drawn[0].candidate.comp}.`
          : `No ${kind.toUpperCase()} candidate was compared.`,
      );
      if (mine.length) gridCharts[kind].render();
    }
  }

  /** What the selected (or hovered) candidate is, with the tests behind its count. */
  function describeCandidate(row) {
    const box = $("grid-detail");
    let text = "Tap a number in the table, or a curve, to select a candidate.";
    if (row) {
      const { choice, candidate, result } = row;
      const u = results.grid.model.unit ? ` ${results.grid.model.unit}` : "";
      text = `${row.rank}: ${nameOf(row)}, ${choice.components} ${candidate.comp}. RMSECV ${fixed(choice.rmsecv)}${u}, RMSEC ${fixed(choice.rmsec)}${u}, RPDCV ${rpdText(choice.rpdcv)}.`;
      if (choice.units) text += ` RMSECV every batch equal ${fixed(choice.units.batch)}, every row equal ${fixed(choice.units.row)}, mean of batches ${fixed(choice.units.mean)}.`;
      const test = choice.test;
      if (test && test.rule !== "lowest") {
        const p = (v) => (v < 0.001 ? v.toFixed(4) : v.toFixed(3));
        text +=
          test.best === 1
            ? ` Its lowest RMSECV is already at 1 ${candidate.comp}.`
            : ` Against its lowest RMSECV (${test.best} ${candidate.comp}), p = ${test.pValues.map((v, k) => `${p(v)} for ${k + 1}`).join(", ")} ${candidate.comp}.`;
      }
      if (result.maxComponents < results.grid.most) text += ` The curve stops at ${result.maxComponents} ${candidate.comp}, the rank of the smallest training fold.`;
    }
    if (box.textContent !== text) box.textContent = text;
  }

  function downloadGrid() {
    const r = results.grid;
    if (!r || stale("grid")) return;
    const num = (v) => (v === Infinity ? "Inf" : Number.isFinite(v) ? String(v) : "");
    const header = ["rank", "preprocessing", "preprocessing_token", "model", "components", "rmsecv", "rmsec", "r2cv", "bias_cv", "reference_sd", "rpdcv_sd_over_rmse", "rule", "status", "message", "unit"];
    const { batches } = r.model;
    if (batches) header.push("error_weighting", "rmsecv_every_batch_equal", "rmsecv_every_row_equal", "rmsecv_mean_of_batches");
    const lines = board().map(({ rank, candidate, choice: c, status, message }) =>
      [rank ?? "", csvCell(candidate.label), csvCell(candidate.token), csvCell(candidate.name), c?.components ?? "", num(c?.rmsecv), num(c?.rmsec), num(c?.r2cv), num(c?.biasCv), num(c?.referenceSD), num(c?.rpdcv), rule() === "vandervoet" ? "van der Voet" : "lowest RMSECV", status, csvCell(message ?? ""), csvCell(r.model.unit ?? ""), ...(batches ? [batches.unitText, num(c?.units?.batch), num(c?.units?.row), num(c?.units?.mean)] : [])].join(","),
    );
    download(`${[header.join(","), ...lines].join("\n")}\n`);
  }

  // The curves of one model: every chain in grey, the lowest in orange, the selected in blue and thick.
  function drawCurves(kind, ctx, chart) {
    const t = chart.theme;
    const all = board().filter((row) => row.choice);
    const mine = all.filter((row) => row.candidate.model === kind);
    if (!mine.length) return;
    const chosen = chosenRow(all);
    // One scale for both models. A curve that shoots up leaves the plot: the axis covers twice the highest minimum.
    const top = Math.min(Math.max(...all.flatMap((row) => row.result.rmsecv)), 2 * Math.max(...all.map((row) => row.choice.rmsecv)));
    chart.setDomain([0.7, results.grid.most + 0.3], [0, top * 1.06 || 1]);
    const line = (values, color, width, dash = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.setLineDash(dash);
      ctx.beginPath();
      values.forEach((v, k) => (k ? ctx.lineTo(chart.sx(k + 1), chart.sy(v)) : ctx.moveTo(chart.sx(k + 1), chart.sy(v))));
      ctx.stroke();
      ctx.setLineDash([]);
    };
    const dot = (row, color, radius) => marker(ctx, "circle", chart.sx(row.choice.components), chart.sy(row.choice.rmsecv), radius, color, t.surface);
    const lowestRow = all[0];
    const others = mine.filter((row) => row !== lowestRow && row !== chosen);
    ctx.globalAlpha = 0.5;
    for (const row of others) line(row.result.rmsecv, t.ink2, 1.25);
    ctx.globalAlpha = 1;
    for (const row of others) dot(row, t.ink2, 3);
    if (mine.includes(lowestRow) && lowestRow !== chosen) {
      line(lowestRow.result.rmsecv, t.series2, 2);
      dot(lowestRow, t.series2, 4.5);
    }
    if (mine.includes(chosen)) {
      line(chosen.result.rmsec, t.series1, 1.5, [5, 4]);
      line(chosen.result.rmsecv, t.series1, 3);
      dot(chosen, t.series1, 6);
    }
  }

  /** The ranks at the right ends of the curves, nudged apart, and the curve under the pointer. */
  function labelCurves(kind, ctx, chart) {
    const all = board().filter((row) => row.choice);
    const mine = all.filter((row) => row.candidate.model === kind);
    if (!mine.length) return;
    const t = chart.theme;
    const p = chart.plot;
    const chosen = chosenRow(all);
    const under = mine.find((row) => row.index === hovered);
    if (under && under !== chosen) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(p.x, p.y, p.w, p.h);
      ctx.clip();
      ctx.strokeStyle = t.ink;
      ctx.lineWidth = 2;
      ctx.beginPath();
      under.result.rmsecv.forEach((v, k) => (k ? ctx.lineTo(chart.sx(k + 1), chart.sy(v)) : ctx.moveTo(chart.sx(k + 1), chart.sy(v))));
      ctx.stroke();
      ctx.restore();
    }
    const gap = 13;
    const ends = mine
      .map((row) => {
        const last = row.result.rmsecv.length;
        return { row, x: chart.sx(last), y: Math.min(p.y + p.h, Math.max(p.y + 5, chart.sy(row.result.rmsecv[last - 1]))) };
      })
      .sort((a, b) => a.y - b.y);
    ends.forEach((e, k) => (e.at = k ? Math.max(e.y, ends[k - 1].at + gap) : e.y));
    // Pushed below the plot: move the stack back up.
    for (let k = ends.length - 1, limit = p.y + p.h - 2; k >= 0; k--, limit = ends[k + 1].at - gap) ends[k].at = Math.min(ends[k].at, limit);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const right = p.x + p.w + 14;
    for (const { row, x, y, at } of ends) {
      const strong = row === chosen || row === all[0] || row === under;
      ctx.strokeStyle = row === chosen ? t.series1 : row === all[0] ? t.series2 : t.axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 4, y);
      ctx.lineTo(right - 3, at);
      ctx.stroke();
      ctx.font = `${strong ? "600 " : ""}12px ${t.font}`;
      ctx.fillStyle = strong ? t.ink : t.ink2;
      ctx.fillText(String(row.rank), right, at);
    }
  }

  /** The candidate whose curve is nearest to a position, within 24 px. */
  function nearestCurve(kind, position) {
    const chart = gridCharts[kind];
    let best = null;
    let least = 24;
    for (const row of board()) {
      if (!row.choice || row.candidate.model !== kind) continue;
      const v = row.result.rmsecv;
      const x = Math.min(v.length, Math.max(1, position.x));
      const k = Math.min(v.length - 1, Math.floor(x));
      const y = v.length === 1 ? v[0] : v[k - 1] + (v[k] - v[k - 1]) * (x - k);
      const away = Math.abs(chart.sy(y) - position.py);
      if (away < least) (least = away), (best = row);
    }
    return best;
  }
  function hoverCurve(row) {
    const next = row?.index ?? null;
    if (next === hovered) return;
    hovered = next;
    for (const chart of Object.values(gridCharts)) chart.paint();
    describeCandidate(row ?? chosenRow());
  }

  const describeInUse = (model) => `${model.lv} ${model.comp}${model.lvAuto ? " (lowest RMSECV)" : model.lvRule === "vandervoet" ? " (van der Voet rule)" : model.lvKept ? " (kept from the log)" : model.lvRecipe ? " (from the recipe)" : " (set by hand)"}, RMSECV ${fixed(model.rmsecv)}${model.unit ? ` ${model.unit}` : ""}${model.batches ? `, ${model.batches.unitText}` : ""}`;

  const RENDER = { permutation: renderPermutation, intervals: renderIntervals, grid: renderGrid };

  const noted = {}; // the results whose lines have room
  function render(kind) {
    const kinds = kind ? [kind] : Object.keys(RENDER);
    for (const k of kinds) {
      RENDER[k]();
      const note = staleNote(k);
      blocks[k].box.classList.toggle("stale", stale(k));
      const line = $(`${blocks[k].box.id}-stale`);
      line.textContent = note;
      line.hidden = !note;
      // Once a line stood there its room stays, for whichever line a fit brings (or none), until the check is run again.
      if (results[k] !== noted[k]) line.parentElement.hidden = true;
      noted[k] = results[k];
      if (!note || !shown) continue;
      if (line.parentElement.hidden) line.parentElement.querySelectorAll("[data-room]").forEach((node) => node.remove());
      line.parentElement.hidden = false;
      shown.keepRoom(line.parentElement, [REFITTING, otherModel(results[k]), ...(k === "permutation" ? [otherRule(results[k])] : [])]);
    }
    renderCode();
  }

  function renderCode() {
    const model = shown;
    for (const [kind, id] of [["permutation", "perm-code"], ["intervals", "ipls-code"], ["grid", "grid-code"]]) {
      $(id).textContent = results[kind]?.code ?? (model ? "Run the check to see its code." : "");
    }
  }

  const modelLine = (text, model, rule) => `Checks the model on screen: ${text}; ${model.rows} calibration ${model.rows === 1 ? model.noun : model.nouns}${rule}.`;

  /** The model on screen changed (or was drawn again): mark results stale, describe the model. */
  let shownKey;
  function refresh() {
    const model = (shown = current());
    // A check of another study is of no use: end it.
    if (running && model?.studyKey !== running.model.studyKey) stop("another study was opened");
    // Drawn again with the same model (a selection, the theme): repaint the charts only.
    const key = model ? JSON.stringify([model.key, model.lvRule, model.gridKey, model.pending, model.requestedWindow]) : null;
    // Room for what a result of the settings asked for can write here: what stands below does not move when it comes.
    if (model) {
      for (const text of [model.askedText, model.text]) if (text) model.keepRoom($("checks-model").parentElement, modelLine(text, model, " (principal components: van der Voet rule)"));
      model.keepRoom($("perm-rechoose-note").parentElement, [true, false].map((auto) => rechooseNote(auto, "van der Voet rule", 10, 10, "PC")));
    }
    if (key === shownKey) {
      if (results.permutation) permChart.render();
      if (results.intervals) iplsChart.render();
      if (results.grid) for (const kind of new Set(results.grid.candidates.map((c) => c.model))) gridCharts[kind].render();
      return;
    }
    shownKey = key;
    syncRechoose();
    // The mean of the batches' errors has no van der Voet test: the list then says so.
    const option = $("grid-rule").querySelector(`option[value="vandervoet"]`);
    const none = model?.batches?.unit === "mean";
    option.disabled = none;
    option.dataset.name ??= option.textContent;
    option.textContent = none ? "van der Voet rule (not for the mean of batch errors)" : option.dataset.name;
    if (none) $("grid-rule").value = "auto";
    // Written only when it changes (it is a live region).
    const said = model ? modelLine(model.text, model, chosenByRule(model) ? ` (${model.model === "pcr" ? "principal components" : "latent variables"}: ${model.lvAuto ? "lowest RMSECV" : "van der Voet rule"})` : "") : "";
    if ($("checks-model").textContent !== said) $("checks-model").textContent = said;
    if (!running) busy(false);
    render();
  }

  // ------------------------------------------------------------ controls

  /** The "choose the count again" box: always on (and fixed) when the page chose the count. */
  function syncRechoose() {
    const box = $("perm-rechoose");
    const auto = chosenByRule(shown);
    box.checked = rechoosing(shown);
    box.disabled = auto;
    $("perm-rechoose-note").textContent = rechooseNote(auto, shown?.lvAuto ? "lowest RMSECV" : "van der Voet rule", shown?.maxComponents ?? 10, shown?.lv ?? "", shown?.comp ?? "LV");
  }
  function rechooseNote(auto, rule, max, lv, comp) {
    return auto
      ? `The page chose the count (${rule}), so every shuffle chooses it again by the same rule, over 1–${max} ${comp}: otherwise the shuffles would not face the choice the real responses had, and p would be too small. This takes longer than a fixed count (about 2–3 times on beer).`
      : `Off: every shuffle uses your ${lv} ${comp}, which tests that one model. On (recommended if you picked the count from the RMSECV curve): every shuffle chooses the lowest RMSECV of 1–${max} ${comp}, so the test also covers that choice; it takes longer (about 2–3 times on beer).`;
  }
  $("perm-rechoose").addEventListener("change", () => {
    if (!chosenByRule(shown)) rechooseByHand = $("perm-rechoose").checked;
  });

  // A check that cannot even start (the model's rows cannot be read) says why.
  const guarded = (kind, run) => () => {
    try {
      run();
    } catch (error) {
      blocks[kind].status.className = "code-status fail";
      blocks[kind].status.textContent = `The check could not start: ${plainWords(error)}`;
    }
  };
  blocks.permutation.run.addEventListener("click", guarded("permutation", runPermutation));
  blocks.intervals.run.addEventListener("click", guarded("intervals", runIntervals));
  blocks.grid.run.addEventListener("click", guarded("grid", runGrid));
  $("grid-rule").addEventListener("change", () => results.grid && renderGrid());
  $("grid-use").addEventListener("click", () => {
    const row = chosenRow();
    if (row && !frozen("grid") && !isInUse(row)) useCandidate({ token: row.candidate.token, model: row.candidate.model, rule: rule() });
  });
  $("grid-download").addEventListener("click", downloadGrid);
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
    // The comparison as listed: rank, candidate, status and the values under the rule in the card.
    board: () => structuredClone(board().map(({ rank, candidate, choice, status, message }) => ({ rank, token: candidate.token, model: candidate.model, status, message, ...choice }))),
    lastSent: () => structuredClone(lastSent),
  };
  refresh();
  return { refresh, stop };
}

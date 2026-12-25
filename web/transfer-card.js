// The Calibration transfer card: the model on screen (fitted on the primary
// instrument's calibration rows) applied to a secondary instrument's spectra
// through pw.directStandardization, piecewiseDirectStandardization or
// spectralSpaceTransform, fitted on transfer standards (calibration samples
// measured on both instruments, paired by id).
//
// app.js gives the model on screen as public-API pieces (transferModel():
// checkedModel() and the study's ids) and reads secondary spectra through
// its own "Open spectra…" readers (openSpectraFiles with a sink). The
// computation runs in transfer-worker.js, one run at a time; Stop
// terminates the worker.
//
// Blind mode. The worker never receives a test reference or any secondary
// reference value: the primary test rows and the secondary spectra are sent
// with every reference replaced by NaN, and it fits the model on the
// calibration rows (their references are the fit's) and predicts. The
// transfer standards are calibration samples chosen by id, by a list, or by
// Kennard-Stone on the primary spectra: no reference value decides them.
// RMSEP is computed here with pw.evaluate, and only when it may be shown:
// the primary test RMSEP and any secondary RMSEP over a row that counts as
// a test row (a secondary row whose role is test, or whose id is not a
// calibration sample of the primary study) stay hidden while the page hides
// test results, or holds back those of the model the result is of; once
// shown, the page logs it (logTransferExposure) as it logs its own test
// results, naming the model and the transfer. The
// predictions CSV leaves those rows' measured values and residuals empty
// while hidden, as the page's predictions CSV does.
//
// A result belongs to the model, the secondary file and the settings it was
// run with (its key): when any changes it is kept but marked stale, and it
// cannot be exported until it is run again. Results are not saved in
// analysis files.

import * as pw from "./patworks.js";
import { Chart, padded } from "./plot.js";
import { oneLine, plainWords } from "./analysis.js";
import { afterPress } from "./press.js";

const $ = (id) => document.getElementById(id);
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
const fixed = (value, digits = 4) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const idsText = (ids, max = 6) => (ids.length <= max ? ids.join(", ") : `${ids.slice(0, max - 1).join(", ")}, …, ${ids[ids.length - 1]}`);
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

export const METHODS = {
  DirectStandardization: { abbr: "DS", factory: "directStandardization", name: "direct standardization" },
  PiecewiseDirectStandardization: { abbr: "PDS", factory: "piecewiseDirectStandardization", name: "piecewise direct standardization" },
  SpectralSpaceTransform: { abbr: "SST", factory: "spectralSpaceTransform", name: "spectral space transformation" },
};

/** README's ten standards for the simulated second instrument: C1, C5, ..., C37. */
const EXAMPLE_STANDARDS = Array.from({ length: 10 }, (_, k) => `C${4 * k + 1}`);

/** The simulation of docs/SCRIPT_RECIPES.md (and tools/make_transfer_reference.py), as code. */
const SIMULATION_CODE = [
  `// The simulated second instrument (README, docs/SCRIPT_RECIPES.md): 1.5 nm shift, Gaussian blur SD 1.2 channels,`,
  `// gain 0.97->1.03 along the axis, +0.02 offset, applied to every beer on the whole axis.`,
  `const simulateSecond = (d) => {`,
  `  const ax = Array.from(d.axis), p = ax.length;`,
  `  const kern = Array.from({ length: 13 }, (_, k) => Math.exp(-((k - 6) ** 2) / (2 * 1.2 ** 2)));`,
  `  const ksum = kern.reduce((a, b) => a + b);`,
  `  const s = pw.interpolateAxis({ X: d.X, rows: d.rows, cols: p, axis: ax },`,
  `    { commonXAxis: ax.map((a) => a - 1.5), method: "linear", left: null, right: null });`,
  `  const blur = Array.from({ length: d.rows }, (_, i) => ax.map((_, j) =>`,
  `    kern.reduce((v, w, k) => v + (w / ksum) * s.X[i * p + Math.min(p - 1, Math.max(0, j + k - 6))], 0)));`,
  `  const gain = ax.map((a) => 0.97 + (0.06 * (a - ax[0])) / (ax[p - 1] - ax[0]));`,
  `  const delta = blur.map((r, i) => r.map((v, j) => v - d.X[i * p + j]));`,
  `  return pw.addOffset(pw.scaleByFactor(pw.addOffset(d, delta), gain), 0.02);`,
  `};`,
  `const secondary = simulateSecond(await pw.datasets.load("beer"));`,
];

/** A transfer method's options as the page sets them (the library fills in the rest). */
function methodOptions(method) {
  const n = (id) => (($(id).value ?? "").trim() === "" ? NaN : Number($(id).value));
  if (method === "DirectStandardization") return { backgroundCorrection: $("transfer-ds-bg").checked };
  if (method === "PiecewiseDirectStandardization") return { windowLength: n("transfer-pds-window"), numComponents: n("transfer-pds-components"), poolingWindow: n("transfer-pds-pooling") };
  return { numComponents: n("transfer-sst-components") };
}

/** "PDS (W = 7, 2 components)", "DS (background correction)", "SST (4 components)". */
export function methodLabel(method, options) {
  const abbr = METHODS[method].abbr;
  if (method === "DirectStandardization") return `${abbr} (${options.backgroundCorrection ? "background correction" : "no background correction"})`;
  if (method === "PiecewiseDirectStandardization") {
    return `${abbr} (W = ${options.windowLength}, ${plural(options.numComponents, "component")}${options.poolingWindow > 1 ? `, pooling window ${options.poolingWindow}` : ""})`;
  }
  return `${abbr} (${plural(options.numComponents, "component")})`;
}

const optionsCode = (options) => `{ ${Object.entries(options).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ")} }`;

/**
 * Ids typed in the list field. One id per line when there are several
 * lines and no line holds a comma, semicolon or tab (so an id may hold
 * spaces); otherwise ids are separated by commas, semicolons, tabs and new
 * lines. A quoted id ("C1, rerun") keeps its separators; "" inside quotes is
 * a quote. Each id is trimmed; empty ones are dropped.
 */
export function parseIds(text) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = raw.split("\n").filter((line) => line.trim());
  const separators = lines.length > 1 && !lines.some((line) => /[,;\t]/.test(line)) ? "\n" : ",;\t\n";
  const ids = [];
  let current = "";
  let quoted = false;
  let wasQuoted = false;
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (quoted) {
      if (c === '"' && raw[k + 1] === '"') (current += '"'), k++;
      else if (c === '"') quoted = false;
      else current += c;
    } else if (c === '"' && !current.trim()) {
      quoted = wasQuoted = true;
      current = "";
    } else if (separators.includes(c)) {
      ids.push(wasQuoted ? current : current.trim());
      current = "";
      wasQuoted = false;
    } else if (!(wasQuoted && /\s/.test(c))) current += c;
  }
  ids.push(wasQuoted ? current : current.trim());
  return ids.filter((id) => id !== "");
}

/** Write a text only when it changes (live regions announce every write). */
const say = (element, text) => {
  if (element.textContent !== text) element.textContent = text;
};

const words = (t) => String(t ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** A unit compared without any whitespace or case: "%Plato" is "% Plato". */
const unitKey = (u) => String(u ?? "").replace(/\s+/g, "").toLowerCase();
const responseText = ({ name, unit }) => (name ? (unit ? `${name} (${unit})` : name) : unit ? `an unnamed column (${unit})` : "an unnamed column");

/**
 * Whether a secondary file's reference values can be scored against the
 * model's predictions: { level: "same" } (same name and unit, or no
 * reference values), { level: "warn", text } (the units agree, or one is
 * missing, but the names differ: scored, with a warning), or
 * { level: "differ", text, theirs, ours } (both units given and different:
 * not scored unless the user confirms they are the same quantity).
 */
export function compareResponse(dataset, response) {
  if (!dataset.y.some(Number.isFinite)) return { level: "same" };
  const theirs = { name: dataset.responseName ?? "", unit: dataset.responseUnit ?? "" };
  const ours = { name: response.name ?? "", unit: response.unit ?? "" };
  const a = unitKey(theirs.unit);
  const b = unitKey(ours.unit);
  const names = words(theirs.name) === words(ours.name);
  if (a && b && a !== b) return { level: "differ", theirs, ours, text: `the secondary file's reference values are ${responseText(theirs)}, and the model predicts ${responseText(ours)}` };
  if (names && theirs.unit.trim() === ours.unit.trim()) return { level: "same" };
  const why = a === b ? (theirs.unit.trim() === ours.unit.trim() ? "the same unit" : "the same unit, written differently") : `no unit on ${a ? "the model's" : "the secondary's"} side`;
  return { level: "warn", theirs, ours, text: `the secondary file's reference values are ${responseText(theirs)} and the model predicts ${responseText(ours)}: scored as the same quantity (${why})` };
}

export function attachTransferCard(host) {
  let worker = null;
  let jobs = 0;
  let running = null; // { id, kind, started, timer, ... }
  let lastSent = null; // what the last transfer job was given, for the page checks
  let shown = null; // the model on screen (host.current())
  let secondary = null; // { dataset, digest, name, fileName, plan, simulated, studyKey, clash }
  let result = null; // the last run: see finish()
  let chart = null;
  let testDelay = 0; // ms the worker waits before a job (page checks only)

  // ------------------------------------------------------------ worker

  function ensureWorker() {
    if (!worker) {
      worker = new Worker(new URL("./transfer-worker.js", import.meta.url), { type: "module" });
      const mine = worker;
      worker.onmessage = afterPress(({ data: message }) => {
        if (!running || message.id !== running.id) return;
        finish(message.type === "done" ? "done" : "failed", message);
      });
      worker.onerror = afterPress(
        (event) => {
          if (worker !== mine) return; // (stopped meanwhile)
          worker.terminate();
          worker = null;
          finish("failed", { message: event.message || "The transfer's worker could not start (transfer-worker.js did not load)." });
        },
        (event) => event.preventDefault?.(),
      );
    }
    return worker;
  }

  function busy(on) {
    if (on) document.body.dataset.transfer = "1";
    else delete document.body.dataset.transfer;
    $("transfer-stop").disabled = !on;
    $("transfer-example").disabled = on;
    $("transfer-open").disabled = on;
    syncRun();
  }

  function start(kind, job, extra) {
    if (running) return;
    const id = ++jobs;
    running = { id, kind, started: performance.now(), timer: null, ...extra };
    const status = $("transfer-status");
    status.className = "code-status";
    status.textContent = kind === "simulate" ? "Simulating the second instrument…" : "Running the transfer…";
    const tick = () => {
      if (running?.id === id) $("transfer-progress").textContent = `Running… (${seconds(performance.now() - running.started)}). Stop ends it.`;
    };
    tick();
    running.timer = setInterval(tick, 250);
    busy(true);
    try {
      ensureWorker().postMessage({ ...job, id, kind, testDelay });
    } catch (error) {
      finish("failed", { message: error.message });
    }
  }

  function finish(outcome, message) {
    const job = running;
    if (!job) return;
    clearInterval(job.timer);
    running = null;
    $("transfer-progress").textContent = "";
    const status = $("transfer-status");
    status.className = "code-status";
    const ms = message?.ms ?? performance.now() - job.started;
    if (job.kind === "simulate") {
      if (outcome === "done") {
        // The README's standards, so the card reproduces its table.
        $("transfer-std-mode").value = "list";
        $("transfer-std-ids").value = EXAMPLE_STANDARDS.join(", ");
        syncControls();
        useSecondary({
          dataset: new pw.Dataset(message.result.fields),
          digest: "simulated-second-instrument-v1",
          name: "the simulated second instrument",
          fileName: null,
          plan: null,
          simulated: true,
          studyKey: job.studyKey,
          prefix: "",
          attachRefused: "",
          attachedNames: [],
        });
        status.textContent = `Simulated in ${seconds(ms)}.`;
        $("transfer-file-status").textContent =
          "Secondary spectra: beer's 60 spectra as a simulated second instrument would measure them (the README's simulation: 1.5 nm shift, Gaussian blur SD 1.2 channels, gain 0.97→1.03 along the axis, +0.02), " +
          "with the same ids, roles and reference values. Standards set to the README's ten calibration beers, C1, C5, …, C37.";
      } else if (outcome === "stopped") {
        status.textContent = `Stopped after ${seconds(ms)}.`;
      } else {
        status.className = "code-status fail";
        status.textContent = `The simulation failed: ${message.message}`;
      }
    } else if (outcome === "done") {
      result = makeResult(job, message.result, ms);
      status.textContent = `Done in ${seconds(ms)}.`;
    } else if (outcome === "stopped") {
      status.textContent = message?.dropped
        ? `Stopped after ${seconds(ms)}: ${message.reason}, so the secondary spectra and the results were dropped.`
        : `Stopped after ${seconds(ms)}${message?.reason ? ` (${message.reason})` : ""}; ${result ? "the result below is from an earlier run." : "no result."}`;
    } else {
      status.className = "code-status fail";
      status.textContent = `The transfer could not be run: ${message.ofModel ? plainWords(message.message) : message.message}`;
    }
    busy(false);
    render();
  }

  function stop(reason, { dropped = false } = {}) {
    if (!running) return;
    worker?.terminate();
    worker = null;
    finish("stopped", { reason: typeof reason === "string" ? reason : null, dropped });
  }

  // ------------------------------------------------------------ secondary spectra

  /** Why secondary spectra cannot be used (the readers' checks passed), or "". */
  function check(dataset) {
    // Missing values are refused when they matter: inside the window (or anywhere, to interpolate).
    if (dataset.cols < 2) return "its spectra have fewer than 2 points.";
    const model = host.current();
    if (!model) return "the model on screen is not ready yet; try again in a moment.";
    const own = new Set(model.modelIds);
    if (!dataset.ids.some((id, i) => own.has(id) && dataset.roles[i] !== "test")) {
      return (
        `none of its ids (${idsText(dataset.ids, 4)}) is a calibration ${model.noun} of the model (${idsText(model.modelIds, 4)}) outside the file's test rows. ` +
        "The transfer standards are paired by id: the secondary file must name them as the primary does."
      );
    }
    return "";
  }

  /**
   * The card holds one secondary file at a time: a new one replaces it, its
   * attachments (detached unless the new file took them over) and its result,
   * whose code read those files.
   */
  function useSecondary(next) {
    if (secondary?.attachedNames?.length) host.detach(secondary.attachedNames.filter((name) => !next.attachedNames?.includes(name)));
    secondary = next;
    result = null;
    finiteCache = null;
    $("transfer-standard").replaceChildren();
    $("transfer-same-response").checked = false;
    say($("transfer-status"), "");
    refresh(true);
  }

  async function openFiles(list) {
    const status = $("transfer-file-status");
    if (!list.length) return;
    if (running) {
      status.textContent = "A run is under way; stop it or wait, then open the files again.";
      return;
    }
    const studyKey = host.studyKey();
    await host.open(list, {
      status,
      check,
      open: ({ dataset, digest, name, fileName, plan, files, notes }) => {
        if (host.studyKey() !== studyKey) {
          status.textContent = `${name} was not opened: another study was opened meanwhile.`;
          return;
        }
        // Replaces the previous secondary's attachments.
        const attached = host.attach(files, notes ?? [], secondary?.attachedNames ?? []);
        useSecondary({ dataset, digest, name, fileName, plan, simulated: false, studyKey, prefix: attached.prefix ?? "secondary/", attachRefused: attached.refused ?? "", attachedNames: attached.names ?? [] });
        const model = shown;
        const response = model ? compareResponse(dataset, model.response) : { level: "same" };
        const axis = dataset.axis;
        const tests = dataset.roles.filter((r) => r === "test").length;
        const references = dataset.y.filter(Number.isFinite).length;
        status.textContent =
          `Secondary spectra: ${name}, ${dataset.rows} spectra of ${dataset.cols} points (${axis[0]}–${axis[axis.length - 1]}${dataset.axisUnit ? ` ${dataset.axisUnit}` : ""}), ` +
          `${tests ? `${tests} test rows, ` : ""}${references ? `${references} with reference values` : "no reference values (nothing can be scored)"}; ` +
          `${plural(pool().length, "id")} in common with the model's calibration ${model?.nouns ?? "samples"}. ` +
          (response.level === "differ" ? `Nothing will be scored unless you confirm below that they are the same quantity: ${response.text}. ` : "") +
          (response.level === "warn" ? `Note: ${response.text}. ` : "") +
          (attached.refused
            ? `${attached.refused} The code below needs them attached under ${JSON.stringify(attached.prefix ?? "secondary/")} names. `
            : `Attached to the script cell as ${listed(Object.keys(files).slice(0, 3).map((n) => `files["${attached.prefix}${n}"]`))}${Object.keys(files).length > 3 ? ", …" : ""} for the code below. `) +
          `${notes?.length ? `${notes.join(" ")} ` : ""}It stays on this device.`;
      },
    });
  }

  // ------------------------------------------------------------ settings

  /** Ids of the model's calibration rows also in the secondary file (outside its test rows), in the primary's order. */
  function pool() {
    if (!secondary || !shown) return [];
    const there = new Map(secondary.dataset.ids.map((id, i) => [id, secondary.dataset.roles[i]]));
    return shown.modelIds.filter((id) => there.has(id) && there.get(id) !== "test");
  }

  /**
   * How the secondary spectra reach the model's axis: { mode: "window", from, to } when they hold the
   * model's points, { mode: "interpolate", method } when asked to resample, or { refused } with why.
   */
  function alignment() {
    if (!secondary || !shown) return { refused: "" };
    const want = shown.windowAxis;
    const have = secondary.dataset.axis;
    const unit = (u) => (u ?? "").trim();
    const span = (axis) => [Math.min(axis[0], axis[axis.length - 1]), Math.max(axis[0], axis[axis.length - 1])];
    const u1 = unit(shown.axisUnit);
    const u2 = unit(secondary.dataset.axisUnit);
    const describe = (axis, u) => `${axis.length} points, ${span(axis)[0]}–${span(axis)[1]}${u ? ` ${u}` : ""}`;
    if (u1 && u2 && u1 !== u2) return { refused: `The secondary axis is in ${u2} and the model's in ${u1}; convert one first (spectra are never converted here, nor interpolated across units).`, units: true };
    const n = want.length;
    const forward = have.indexOf(want[0]);
    const backward = have.indexOf(want[n - 1]);
    const sameGrid = forward >= 0 && forward + n <= have.length && want.every((v, j) => have[forward + j] === v);
    // The same points in the opposite order (a wavenumber axis written high to low): reversed, no value changes.
    const reverse = !sameGrid && backward >= 0 && backward + n <= have.length && want.every((v, j) => have[backward + n - 1 - j] === v);
    if (sameGrid || reverse) {
      const bad = nonFinite(reverse ? backward : forward, n);
      if (bad) return { refused: bad, reversed: reverse };
      return { mode: "window", from: want[0], to: want[n - 1], reverse, reversed: reverse, differs: false };
    }
    const [lo2, hi2] = span(have);
    const [lo1, hi1] = span(want);
    const where = `The secondary spectra (${describe(have, u2)}) are not on the model's axis (the window, ${describe(want, u1)})`;
    if (hi2 < lo1 || lo2 > hi1) return { refused: `${where}, and their ranges do not overlap: there is nothing to transfer. Open spectra that cover the model's window.`, differs: true };
    if (lo1 < lo2 || hi1 > hi2) {
      return { refused: `${where}, and the window reaches beyond them (${lo2}–${hi2}): nothing is extrapolated. Narrow the window to lie within ${lo2}–${hi2}.`, differs: true };
    }
    if (!$("transfer-interpolate").checked) return { refused: `${where}. Tick Interpolate to resample them onto the model's points, or open spectra on the primary's axis.`, differs: true };
    const bad = nonFinite(0, have.length);
    if (bad) return { refused: bad, differs: true };
    return { mode: "interpolate", method: $("transfer-interp-method").value, differs: true };
  }

  /** Secondary spectra with a missing or infinite value in columns [first, first + count), in words, or "" (cached). */
  let finiteCache = null;
  function nonFinite(first, count) {
    const d = secondary.dataset;
    const key = `${first}|${count}`;
    if (finiteCache?.dataset === d && finiteCache.key === key) return finiteCache.text;
    const bad = [];
    for (let i = 0; i < d.rows; i++) {
      for (let j = first; j < first + count; j++) {
        if (!Number.isFinite(d.X[i * d.cols + j])) {
          bad.push(d.ids[i]);
          break;
        }
      }
    }
    const where = count === d.cols ? "" : " inside the model's window";
    const text = bad.length ? `${plural(bad.length, "secondary spectrum has", "secondary spectra have")} missing or infinite values${where} (${idsText(bad, 5)}); the transfer needs finite spectra${count === d.cols && first === 0 ? " (interpolation reads every point)" : ""}.` : "";
    finiteCache = { dataset: d, key, text };
    return text;
  }

  /** The standards as chosen now: { mode, ids } (all, list), { mode: "ks", count }, or { refused }. */
  function standardsChoice() {
    const common = pool();
    const mode = $("transfer-std-mode").value;
    if (!secondary) return { refused: "", mode, common };
    if (!common.length) return { refused: `No transfer standards: none of the secondary ids is a calibration ${shown?.noun ?? "sample"} of the model outside the secondary test rows.`, mode, common };
    if (mode === "all") return { mode, ids: common, common };
    if (mode === "ks") return { mode, count: Number($("transfer-std-count").value), common };
    const ids = parseIds($("transfer-std-ids").value);
    if (!ids.length) return { refused: "Type the ids of the standards (for example C1, C5, C9; or one per line; quote an id that holds a comma).", mode, common };
    // The ids as read, each quoted, so a separator read wrongly shows.
    const quotedList = (list, max = 8) => {
      const q = list.map((id) => JSON.stringify(id));
      return (q.length <= max ? q : [...q.slice(0, max - 1), "…", q[q.length - 1]]).join(", ");
    };
    const read = `Read ${plural(ids.length, "id")}: ${quotedList(ids)}. `;
    const twice = [...new Set(ids.filter((id, k) => ids.indexOf(id) !== k))];
    if (twice.length) return { refused: `${read}${quotedList(twice, 4)} ${twice.length > 1 ? "are" : "is"} listed twice.`, mode, common };
    const known = new Set(common);
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) {
      return {
        refused: `${read}${quotedList(unknown, 4)} ${unknown.length > 1 ? "are not calibration samples" : "is not a calibration sample"} of the model in the secondary file (outside its test rows); standards must be both.`,
        mode,
        common,
      };
    }
    return { mode, ids, common };
  }

  /** Everything a run depends on besides the model and the secondary file: its key part. */
  function settings() {
    const method = $("transfer-method").value;
    const options = methodOptions(method);
    const align = alignment();
    const standards = standardsChoice();
    // "Score anyway": only for reference values whose unit clearly differs from the model's.
    const sameResponse = Boolean(secondary && shown && responseOf().level === "differ" && $("transfer-same-response").checked);
    return {
      method,
      options,
      align,
      standards,
      sameResponse,
      key: JSON.stringify([method, options, align.mode ?? null, align.method ?? null, Boolean(align.reverse), standards.mode, standards.ids ?? null, standards.count ?? null, sameResponse]),
    };
  }

  /** compareResponse for the secondary file and the model on screen (cached). */
  let responseCache = null;
  function responseOf() {
    if (!secondary || !shown) return { level: "same" };
    if (responseCache?.secondary !== secondary || responseCache.key !== JSON.stringify(shown.response)) {
      responseCache = { secondary, key: JSON.stringify(shown.response), value: compareResponse(secondary.dataset, shown.response) };
    }
    return responseCache.value;
  }

  const keyOf = (model, s) => JSON.stringify([model?.studyKey, model?.modelKey, secondary?.digest ?? null, s.key]);

  // ------------------------------------------------------------ run

  function run() {
    const model = (shown = host.current());
    const status = $("transfer-status");
    const refuse = (why) => {
      status.className = "code-status fail";
      status.textContent = why;
    };
    if (!model) return refuse("The model on screen is not ready yet.");
    if (model.pending) return refuse("The settings changed and the model is being refitted: run the transfer once it is drawn.");
    if (!secondary) return refuse("Open the secondary spectra first.");
    const s = settings();
    if (s.align.refused !== undefined) return refuse(s.align.refused || "Open the secondary spectra first.");
    if (s.standards.refused !== undefined) return refuse(s.standards.refused);
    // The library checks the options (its own errors), before anything is sent.
    try {
      pw[METHODS[s.method].factory](s.options);
    } catch (error) {
      return refuse(`${error.code ? `${error.code}: ` : ""}${error.message}`);
    }
    const noReferences = (dataset) => ({ ...dataset, y: new Float64Array(dataset.rows).fill(NaN) });
    const calibration = model.complete; // (the standards need every point)
    const fitted = model.calibration;
    const test = model.hasTest ? model.test : null;
    const job = {
      primary: { ...calibration },
      // A model that fills gaps itself is fitted on the spectra with their gaps.
      ...(fitted === calibration ? {} : { withGaps: fitted.X }),
      primaryTest: test ? noReferences(test) : null,
      secondary: noReferences(secondary.dataset),
      align: s.align.mode === "window" ? { mode: "window", from: s.align.from, to: s.align.to, reverse: Boolean(s.align.reverse) } : { mode: "interpolate", method: s.align.method },
      standards:
        s.standards.mode === "ks"
          ? { mode: "ks", count: s.standards.count, pool: s.standards.common, ranges: model.keptRanges ?? null }
          : { mode: s.standards.mode, ids: s.standards.ids },
      method: s.method,
      options: s.options,
      steps: model.template.steps,
    };
    lastSent = {
      primaryIds: [...calibration.ids],
      primaryRoles: [...calibration.roles],
      primaryTestIds: test ? [...test.ids] : [],
      primaryTestReferences: test ? job.primaryTest.y.filter((v) => !Number.isNaN(v)).length : 0,
      secondaryIds: [...secondary.dataset.ids],
      secondaryReferences: job.secondary.y.filter((v) => !Number.isNaN(v)).length,
      standards: job.standards,
    };
    start("transfer", job, {
      studyKey: model.studyKey,
      model: summary(model),
      settings: s,
      key: keyOf(model, s),
      secondary,
      calibration,
      test,
    });
  }

  /** What a result keeps of the model it was run on (no template). */
  function summary(model) {
    const keep = ["studyKey", "modelKey", "text", "noun", "nouns", "unit", "axisUnit", "axisLabel", "from", "to", "lv", "comp", "model", "templateCode", "prelude", "completePrelude", "gapsBack", "hasTest", "bundled", "signal", "response", "keptRanges"];
    return { ...Object.fromEntries(keep.map((name) => [name, model[name]])), calibrationIds: new Set(model.calibrationIds), modelIds: new Set(model.modelIds) };
  }

  function makeResult(job, data, ms) {
    const sec = job.secondary.dataset;
    const standards = new Set(data.ids);
    const position = new Map(data.secondaryIds.map((id, i) => [id, i]));
    // Scored: the secondary test rows with a reference value, or (without any) every row with one that is not a standard.
    const withReference = data.secondaryIds.filter((id) => Number.isFinite(sec.y[sec.ids.indexOf(id)]));
    const roleOf = new Map(sec.ids.map((id, i) => [id, sec.roles[i]]));
    const testRows = withReference.filter((id) => roleOf.get(id) === "test");
    // Another response (name or unit) is not scored against the model's predictions.
    const response = compareResponse(sec, job.model.response);
    const confirmed = response.level === "differ" && job.settings.sameResponse;
    const mismatch = response.level === "differ" && !confirmed ? response.text : "";
    // Scored with a note: names that differ (warn), or units confirmed by the user as the same quantity.
    const responseNote =
      response.level === "warn"
        ? response.text
        : confirmed
          ? `scored although the units differ, confirmed by the user as the same quantity: the secondary file's ${responseText(response.theirs)} as the model's ${responseText(response.ours)}`
          : "";
    const scored = mismatch ? [] : testRows.length ? testRows : withReference.filter((id) => !standards.has(id));
    // A row "counts as test" for blind mode when the secondary file calls it test or the primary study has no calibration sample of its id.
    const testLike = (id) => roleOf.get(id) === "test" || !job.model.calibrationIds.has(id);
    const calPosition = new Map(job.calibration.ids.map((id, i) => [id, i]));
    const p = job.calibration.cols;
    const r = {
      key: job.key,
      model: job.model,
      settings: job.settings,
      secondary: job.secondary,
      test: job.test,
      data,
      ms,
      standards: data.ids,
      scored,
      scoredFrom: testRows.length ? "test" : "others",
      testLike,
      scoredTestLike: scored.filter(testLike).length,
      // Scored rows that are rows of the model (fitted on their primary spectra); excluded ones are not.
      scoredCalibration: scored.filter((id) => job.model.modelIds.has(id)).length,
      mismatch,
      responseNote,
      position,
      primaryStandards: new Map(data.ids.map((id) => [id, Array.from(job.calibration.X.subarray(calPosition.get(id) * p, (calPosition.get(id) + 1) * p))])),
      rmsep: null, // { primary, untransferred, transferred }: computed when they may be shown
    };
    r.code = code(r);
    r.label = methodLabel(job.settings.method, job.settings.options);
    // (One after the other: they are as many as the rows, too many for the arguments of a call.)
    const choices = document.createDocumentFragment();
    for (const id of data.ids) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = id;
      choices.append(option);
    }
    $("transfer-standard").replaceChildren(choices);
    return r;
  }

  // ------------------------------------------------------------ code

  function code(r) {
    const m = r.model;
    const s = r.settings;
    const sec = r.secondary;
    const factory = METHODS[s.method].factory;
    const align =
      s.align.mode === "window" && s.align.reverse
        ? [
            `// The secondary axis runs the other way: the model's window, the same points, its columns reversed (no value changes).`,
            `const inWindow = secondary.window(${s.align.from}, ${s.align.to});`,
            `const secondaryOnAxis = new pw.Dataset({ ...inWindow, axis: Float64Array.from(inWindow.axis).reverse(),`,
            `  X: Float64Array.from(inWindow.X, (_, k) => inWindow.X[k - (k % inWindow.cols) + inWindow.cols - 1 - (k % inWindow.cols)]) });`,
          ]
        : s.align.mode === "window"
        ? [`const secondaryOnAxis = secondary.window(${s.align.from}, ${s.align.to}); // the model's window, the same points`]
        : [
            oneLine(`// Resampled onto the model's axis (pw.interpolateAxis, ${s.align.method}); nothing is extrapolated.`),
            `const secondaryOnAxis = pw.interpolateAxis(secondary, { commonXAxis: Array.from(cal.axis), method: ${JSON.stringify(s.align.method)} });`,
          ];
    const quoted = (ids) => `[${ids.map((id) => JSON.stringify(id)).join(", ")}]`;
    const standards =
      s.standards.mode === "ks"
        ? [
            oneLine(`// Transfer standards: Kennard-Stone picks ${s.standards.count} of the ${s.standards.common.length} calibration ${m.nouns} in both files, on the primary spectra of the window`),
            oneLine(`// as measured${m.keptRanges ? ", without the excluded variables" : ""} (no preprocessing; no reference value is used).`),
            `const ks = await pw.selectSamples(cal, { count: ${s.standards.count}, method: "kennard-stone", included: ${quoted(s.standards.common)}${m.keptRanges ? `, steps: [pw.selectRange({ ranges: ${JSON.stringify(m.keptRanges)} })]` : ""} });`,
            `const ids = ks.ids; // ${oneLine(idsText(r.standards, 12))}`,
          ]
        : [
            oneLine(`// Transfer standards: ${s.standards.mode === "all" ? `every calibration ${m.noun} of the model in both files` : "the ids listed"} (${r.standards.length}).`),
            `const ids = ${quoted(r.standards)};`,
          ];
    const attachedAs = (names) => names.map((name) => `files["${sec.prefix}${name}"]`).join(", ");
    const how = sec.attachRefused ? "they were too large to attach here" : "Open secondary spectra… attaches them";
    const needs = sec.simulated
      ? []
      : sec.plan
        ? [oneLine(`// Needs the secondary files attached as ${attachedAs([...sec.plan.jcamp, ...sec.plan.spc, ...(sec.plan.opus ?? []), ...(sec.plan.mrspectra ?? []).flat(), sec.plan.table])} (${how}).`)]
        : [oneLine(`// Needs ${sec.fileName} attached as ${attachedAs([sec.fileName])}, the secondary file (${how}).`)];
    return [
      oneLine(`// Calibration transfer: the model on screen (${m.text}), fitted on the primary's calibration rows,`),
      oneLine(`// applied to ${sec.name} through ${methodLabel(s.method, s.options)} learnt from ${plural(r.standards.length, "transfer standard")}.`),
      ...needs,
      ...(m.completePrelude ?? m.prelude),
      ...(m.gapsBack ? [`// The first step of the model fills the gaps itself: it gets them back. The transfer standards need every point.`, `const withTheirGaps = (rows) => ${m.gapsBack("rows")};`] : []),
      ...(m.hasTest ? [`const test = ${m.gapsBack ? `withTheirGaps(data.role("test"))` : `data.role("test")`};`] : []),
      ``,
      ...(sec.simulated ? SIMULATION_CODE : host.readCode(sec, sec.prefix)),
      ...align,
      ``,
      ...standards,
      `const transfer = await pw.${factory}(${optionsCode(s.options)}).fit({ primary: cal.select(ids), secondary: secondaryOnAxis.select(ids) });`,
      `const model = await ${m.templateCode}.fit(${m.gapsBack ? "withTheirGaps(cal)" : "cal"});`,
      ``,
      ...(r.scored.length
        ? [
            ...(r.responseNote ? [oneLine(`// Reference values: ${r.responseNote}.`)] : []),
            oneLine(`// Scored: ${r.scoredFrom === "test" ? "the secondary test rows" : "the secondary rows that are not standards"} with a reference value (${r.scored.length}).`),
            `const scored = secondaryOnAxis.select(${quoted(r.scored)});`,
            `const untransferred = await model.predict(scored);`,
            `const transferred = await transfer.withModel(model).predict(scored);`,
          ]
        : [oneLine(`// Nothing scored: ${r.mismatch || "no secondary row outside the standards has a reference value"}.`), `const transferred = await transfer.transform(secondaryOnAxis);`]),
      `const rmsep = {`,
      ...(m.hasTest ? [`  primaryTest: (await pw.evaluate(test, await model.predict(test))).rmse,`] : []),
      ...(r.scored.length
        ? [`  secondaryAsMeasured: (await pw.evaluate(scored, untransferred)).rmse,`, `  secondaryTransferred: (await pw.evaluate(scored, transferred)).rmse,`]
        : []),
      `};`,
      `console.log(rmsep, transfer.warnings);`,
      `({ rmsep, transfer: transfer.describe() });`,
    ].join("\n");
  }

  // ------------------------------------------------------------ results

  const currentKey = () => keyOf(shown, settings());
  const stale = () => Boolean(result && result.key !== currentKey());
  /** Are test results hidden: on the page, or those of the model that `r` was computed for (a stale result can be of one whose test results are held back)? */
  const hidden = (r = result) => host.hidden(r?.model.modelKey);

  /**
   * RMSEP (pw.evaluate) of what may be shown now: the primary test rows
   * (`primary`), the scored secondary rows as measured and after the
   * transfer (`secondary`). What is not asked for is not computed: its
   * reference values are not read.
   */
  async function scores(r, { primary, secondary: second }) {
    const evaluate = async (dataset, ids, values) => (ids.length ? pw.evaluate(dataset, { ids, values }) : null);
    const at = (values) => r.scored.map((id) => values[r.position.get(id)]);
    const out = {};
    if (primary) out.primary = r.test && r.data.primaryTest ? await evaluate(r.test, r.data.primaryTest.ids, r.data.primaryTest.values) : null;
    if (second) {
      out.untransferred = await evaluate(r.secondary.dataset, r.scored, at(r.data.untransferred));
      out.transferred = await evaluate(r.secondary.dataset, r.scored, at(r.data.transferred));
    }
    return out;
  }

  let scoring = null;
  let noted = null; // the result whose line has room
  function render() {
    const r = result;
    $("transfer-result").hidden = !r;
    $("transfer-code").textContent = r?.code ?? (secondary ? "Run the transfer to see its code." : "");
    const note = stale() ? `Stale: computed for ${r.model.text}, ${r.label}, ${plural(r.standards.length, "standard")}. The model, the secondary spectra or the settings have changed since; run the transfer again.` : "";
    $("transfer-stale").textContent = note;
    $("transfer-stale").hidden = !note;
    // (Once it stood there its room stays, until the transfer is run again.)
    if (r !== noted) $("transfer-stale").parentElement.hidden = true;
    noted = r;
    if (note) {
      $("transfer-stale").parentElement.hidden = false;
      $("transfer-stale").parentElement.querySelectorAll("[data-room]").forEach((node) => node.dataset.room !== note && node.remove());
      shown?.keepRoom($("transfer-stale").parentElement, note);
    }
    $("transfer-results").classList.toggle("stale", Boolean(note));
    $("transfer-download-spectra").disabled = !r || Boolean(note);
    $("transfer-download-predictions").disabled = !r || Boolean(note);
    if (!r) return;
    const blind = hidden(r);
    const primaryHidden = blind;
    const secondaryHidden = blind && r.scoredTestLike > 0;
    // Computed only when shown, and then logged as the page logs its test results.
    const wantPrimary = !primaryHidden && r.model.hasTest && r.rmsep?.primary === undefined;
    const wantSecondary = !secondaryHidden && r.rmsep?.untransferred === undefined;
    if ((wantPrimary || wantSecondary) && !r.rmsep?.error && !scoring) {
      scoring = scores(r, { primary: wantPrimary, secondary: wantSecondary })
        .then((s) => {
          r.rmsep = { ...r.rmsep, ...s };
        })
        .catch((error) => {
          r.rmsep = { ...r.rmsep, error: `${error.code ? `${error.code}: ` : ""}${error.message}` };
        })
        .finally(() => {
          scoring = null;
          // Also when a newer result arrived meanwhile: its scoring starts now.
          render();
        });
    }
    const m = r.model;
    const unit = m.unit ? ` (${m.unit})` : "";
    const table = $("transfer-table");
    const head = document.createElement("tr");
    for (const text of ["Spectra measured on", "Scored", `RMSEP${unit}`, `Bias${unit}`]) {
      const th = document.createElement("th");
      th.textContent = text;
      th.scope = "col";
      head.append(th);
    }
    const rows = [];
    const cell = (score, isHidden, field) => {
      if (isHidden) return { text: "hidden (blind)", hidden: true };
      if (r.rmsep?.error) return { text: "–" };
      if (score === undefined) return { text: "…" };
      return { text: score ? fixed(score[field]) : "–", title: score ? String(score[field]) : "" };
    };
    const n = r.scored.length;
    const scoredText = `${n} ${r.scoredFrom === "test" ? "secondary test" : "secondary"} ${n === 1 ? m.noun : m.nouns}`;
    if (m.hasTest) rows.push(["the primary instrument (the page's test set)", `${r.data.primaryTest?.ids.length ?? 0} test ${m.nouns}`, cell(r.rmsep?.primary, primaryHidden, "rmse"), cell(r.rmsep?.primary, primaryHidden, "bias")]);
    const none = r.mismatch ? "none (another response)" : "none";
    rows.push(["the secondary, as measured (no transfer)", n ? scoredText : none, cell(r.rmsep?.untransferred, secondaryHidden, "rmse"), cell(r.rmsep?.untransferred, secondaryHidden, "bias")]);
    rows.push([`the secondary after ${r.label}`, n ? scoredText : none, cell(r.rmsep?.transferred, secondaryHidden, "rmse"), cell(r.rmsep?.transferred, secondaryHidden, "bias")]);
    const body = document.createElement("tbody");
    for (const row of rows) {
      const tr = document.createElement("tr");
      row.forEach((value, k) => {
        const td = document.createElement(k === 0 ? "th" : "td");
        if (k === 0) td.scope = "row";
        if (typeof value === "string") td.textContent = value;
        else {
          td.textContent = value.text;
          if (value.title) td.title = value.title;
          if (value.hidden) td.className = "hidden-value";
        }
        tr.append(td);
      });
      body.append(tr);
    }
    const thead = document.createElement("thead");
    thead.append(head);
    table.replaceChildren(thead, body);

    // Seen: logged (the page decides whether its blind-mode log runs, and logs a transfer once per lock).
    const seesTest = (!primaryHidden && m.hasTest && r.rmsep?.primary !== undefined) || (!secondaryHidden && r.scoredTestLike > 0 && r.rmsep?.untransferred !== undefined);
    if (r.rmsep && !r.rmsep.error && seesTest) {
      const key = `${m.modelKey}|transfer:${host.digest(JSON.stringify([r.secondary.digest, r.settings.method, r.settings.options, r.standards, r.settings.align.mode, r.settings.align.method ?? null, r.scored]))}`;
      host.log(`Calibration transfer to ${r.secondary.name}, ${r.label}, ${plural(r.standards.length, "standard")}, RMSEP on ${n}: ${m.text}`, key);
    }

    const warnings = [...(r.data.selection?.warnings ?? []), ...r.data.warnings];
    const independence =
      r.scoredCalibration > 0
        ? ` ${r.scoredCalibration} of the ${n} scored ${m.nouns} ${r.scoredCalibration === 1 ? "is a calibration sample" : "are calibration samples"} of the model (their primary spectra were fitted), so this is not an independent test.`
        : "";
    say(
      $("transfer-text"),
      `Transfer on standards: the map was learnt from ${plural(r.standards.length, "transfer standard")} (${idsText(r.standards)}), calibration ${m.nouns} measured on both instruments, ` +
      `${r.settings.standards.mode === "ks" ? `chosen by Kennard–Stone from ${r.settings.standards.common.length} on the primary spectra` : r.settings.standards.mode === "all" ? "every calibration sample of the model in both files" : "the ids listed"}; ` +
      `the model (${m.text}) was fitted on the primary's calibration rows only, and the scored ${m.nouns} are not standards.` +
      independence +
      (r.settings.align.mode === "interpolate" ? ` The secondary spectra were resampled onto the model's axis (${r.settings.align.method} interpolation) before the transfer.` : "") +
      (secondaryHidden || (primaryHidden && m.hasTest)
        ? ` Blind: RMSEP over test reference values (the page's test set; secondary rows that are test rows or not calibration samples of this study) stays hidden ${host.hidden() ? "until you lock the model (Lock and show test results)" : "until you lock that model, whose test results were not seen here: choose it again, then Lock and show test results"}; the predictions were computed without any reference value.`
        : "") +
      (r.rmsep?.error ? ` RMSEP could not be computed: ${r.rmsep.error}` : "") +
      (r.mismatch ? ` Not scored: ${r.mismatch}; the transfer and the transferred spectra do not depend on them. If they are the same quantity, tick Score anyway above and run again.` : "") +
      (r.responseNote ? ` Reference values: ${r.responseNote}.` : "") +
      (warnings.length ? ` Warnings: ${warnings.join(" ")}` : "") +
      ` ${seconds(r.ms)} in a worker.`,
    );
    $("transfer-caveat").textContent =
      `One RMSEP on ${n || "a few"} ${m.nouns} has a sampling error of its own: a transferred RMSEP that comes out below the primary's (as SST's does for beer's 20 test beers in the README) is chance, not a better model. ` +
      "The map is only as good as the standards: they should span the samples to be predicted, and be measured on both instruments close in time.";
    chart?.render();
  }

  // ------------------------------------------------------------ plot

  function drawStandard(ctx, c) {
    const r = result;
    if (!r) return;
    const id = $("transfer-standard").value || r.standards[0];
    const k = r.standards.indexOf(id);
    if (k < 0) return;
    const axis = r.data.axis;
    const p = axis.length;
    const primary = r.primaryStandards.get(id);
    const second = r.data.standardsSecondary[k];
    const i = r.position.get(id);
    const transferred = r.data.transformedX.subarray(i * p, (i + 1) * p);
    let lo = Infinity;
    let hi = -Infinity;
    for (const series of [primary, second, transferred]) for (const v of series) if (Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
    c.setDomain([axis[0], axis[p - 1]], padded(lo, hi, 0.06));
    const t = c.theme;
    ctx.lineWidth = 1.5;
    // The transferred spectrum dashed over the primary's, which it should match.
    for (const [series, colour, dash] of [[second, t.series2, []], [primary, t.series1, []], [transferred, t.series3, [6, 4]]]) {
      ctx.strokeStyle = colour;
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (let j = 0; j < p; j++) {
        const x = c.sx(axis[j]);
        const y = c.sy(series[j]);
        if (j === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    $("chart-transfer").setAttribute("aria-label", `Transfer standard ${id} on the model's axis: measured on the primary, on the secondary, and the secondary after ${r.label}.`);
  }

  // ------------------------------------------------------------ exports

  /** Transferred secondary spectra in the layout pw.datasets.fromCSV reads (the page's CSV), the blind rules applied. */
  function spectraCsv(r) {
    const csv = host.csv;
    const sec = r.secondary.dataset;
    const blind = hidden(r);
    const p = r.data.axis.length;
    const roleOf = new Map(sec.ids.map((id, i) => [id, i]));
    const unit = sec.responseUnit;
    const response = !sec.responseName ? "" : unit ? `${sec.responseName} ${/[()]/.test(unit) ? `[${unit}]` : `(${unit})`}` : sec.responseName;
    const header = ["id", "role", ...(sec.groups ? [sec.groupName || "group"] : []), ...(response ? [response] : []), ...r.data.axis.map(String)];
    const rows = r.data.secondaryIds.map((id, i) => {
      const at = roleOf.get(id);
      const y = blind && r.testLike(id) ? NaN : sec.y[at];
      return [
        csv.cell(id),
        sec.roles[at],
        ...(sec.groups ? [csv.cell(sec.groups[at])] : []),
        ...(response ? [csv.num(y)] : []),
        ...Array.from(r.data.transformedX.subarray(i * p, (i + 1) * p), (v) => String(v)),
      ];
    });
    return csv.text(header.map((h, k) => (k < header.length - p ? csv.cell(h) : h)), rows);
  }

  function predictionsCsv(r) {
    const csv = host.csv;
    const sec = r.secondary.dataset;
    const blind = hidden(r);
    const tag = csv.unitTag();
    const at = new Map(sec.ids.map((id, i) => [id, i]));
    const standards = new Set(r.standards);
    const scored = new Set(r.scored);
    // reference_note: what the secondary's reference values are, when they are not plainly the model's response.
    const header = ["id", "role", "standard", "scored", `measured${tag}`, `predicted_untransferred${tag}`, `predicted_transferred${tag}`, `residual_untransferred${tag}`, `residual_transferred${tag}`, "reference_note"];
    const note = csv.cell(r.responseNote || (r.mismatch ? `not scored: ${r.mismatch}` : ""));
    const rows = r.data.secondaryIds.map((id, i) => {
      const k = at.get(id);
      // Withheld while blind; never written when the file's reference values are another response.
      const withheld = (blind && r.testLike(id)) || Boolean(r.mismatch);
      const y = sec.y[k];
      const u = r.data.untransferred[i];
      const t = r.data.transferred[i];
      return [csv.cell(id), sec.roles[k], standards.has(id) ? "1" : "0", scored.has(id) ? "1" : "0", withheld ? "" : csv.num(y), csv.num(u), csv.num(t), withheld ? "" : csv.num(u - y), withheld ? "" : csv.num(t - y), note];
    });
    return csv.text(header, rows);
  }

  function exportCsv(kind) {
    const r = result;
    const status = $("transfer-export-status");
    if (!r || stale()) {
      status.textContent = "Run the transfer again first: the result is stale.";
      return;
    }
    const what = `transfer-${METHODS[r.settings.method].abbr.toLowerCase()}-${r.standards.length}std-${kind}`;
    const name = host.exportName(what);
    host.download(name, kind === "spectra" ? spectraCsv(r) : predictionsCsv(r), "text/csv");
    status.textContent =
      `${name} offered for download, made on this device.${hidden(r) ? " Blind: the reference values of test rows are left empty." : ""}` +
      (r.mismatch && kind === "predictions" ? ` The measured values and residuals are empty: ${r.mismatch}.` : "") +
      (r.responseNote && kind === "predictions" ? ` Its reference_note column says: ${r.responseNote}.` : "");
  }

  // ------------------------------------------------------------ the card

  function syncControls() {
    const method = $("transfer-method").value;
    for (const label of document.querySelectorAll("#transfer-card [data-method]")) label.hidden = label.dataset.method !== method;
    const mode = $("transfer-std-mode").value;
    $("transfer-std-count-label").hidden = mode !== "ks";
    $("transfer-std-ids-label").hidden = mode !== "list";
    $("transfer-method-note").textContent = {
      DirectStandardization: "DS: one global least-squares map of every variable (Wang, Veltkamp and Kowalski 1991); for many standards. backgroundCorrection centres both sets and puts the offset into a bias (library default: off).",
      PiecewiseDirectStandardization:
        "PDS: for each primary variable a PLS map from the secondary variables within windowLength of it (2W + 1 variables), with an intercept; the usual first choice. poolingWindow M > 1 is PATworks' double-window PDS. Library defaults: windowLength 25, numComponents 2, poolingWindow 1.",
      SpectralSpaceTransform: "SST: the joint SVD of the centred standards on both instruments (Du et al. 2011); for few standards. Library default: numComponents 2 (withMean on, withStd off).",
    }[method];
  }

  function syncRun() {
    const s = shown && secondary ? settings() : null;
    const ready = Boolean(s && !shown.pending && s.align.refused === undefined && s.standards.refused === undefined);
    $("transfer-run").disabled = Boolean(running) || !ready;
    return s;
  }

  function describeStandards(s) {
    const note = $("transfer-std-note");
    if (!secondary || !shown) {
      say(note, "The calibration samples of the model that the secondary file also holds (outside its test rows), paired by id. Kennard–Stone (pw.selectSamples) picks k of them that span the primary spectra of the window as measured (without the excluded variables; no preprocessing), the library's standard way of choosing samples that cover the data; no reference value is used. These ids: separated by commas, or one per line (for ids that hold commas).");
      return;
    }
    const common = s.standards.common;
    if (s.standards.refused !== undefined) {
      say(note, s.standards.refused);
      return;
    }
    if (s.standards.mode === "ks") {
      say(note, `${Number.isInteger(s.standards.count) ? s.standards.count : "k"} standards, picked by Kennard–Stone from the ${common.length} common ids (${idsText(common)}) on the primary spectra of the window as measured${shown.keptRanges ? ", without the excluded variables" : ""} (no preprocessing) when the transfer runs (pw.selectSamples; no reference value is used). Kennard–Stone takes the extreme samples first, so the standards span the spectra.`);
      return;
    }
    say(note, `${plural(s.standards.ids.length, "standard")}: ${idsText(s.standards.ids)}${s.standards.mode === "list" ? ` (of ${common.length} common ids)` : ", every calibration sample of the model in both files"}.`);
  }

  /** The model on screen, the secondary file or a setting changed (or was drawn again). */
  let shownKey;
  function refresh(force = false) {
    const model = (shown = host.current());
    const studyKey = host.studyKey();
    // Another study: the secondary spectra, a run and the result were for the old one (dropped first, so nothing says otherwise).
    if ((secondary && secondary.studyKey !== studyKey) || (running && running.studyKey !== studyKey)) {
      const had = Boolean(secondary);
      if (secondary?.attachedNames?.length) host.detach(secondary.attachedNames);
      secondary = null;
      result = null;
      finiteCache = null;
      $("transfer-standard").replaceChildren();
      if (running) stop("another study was opened", { dropped: true });
      else say($("transfer-status"), "");
      if (had) $("transfer-file-status").textContent = "The secondary spectra were for another study and were dropped; open them again for this one.";
    }
    $("transfer-example").hidden = !model?.bundled;
    const response = responseOf();
    $("transfer-same-response-label").hidden = response.level !== "differ";
    if (response.level === "differ") {
      say($("transfer-same-response-text"), `Score anyway: the secondary's ${responseText(response.theirs)} and the model's ${responseText(response.ours)} are the same quantity`);
    }
    const line = (text, pending) => `Transfers the model on screen: ${text}; fitted on ${model.rows} calibration ${model.rows === 1 ? model.noun : model.nouns} of the primary instrument.${pending ? " (The settings changed; the model is being refitted.)" : ""}`;
    // (With room for what a result of the settings asked for can write here: what stands below does not move when it comes.)
    if (model) for (const text of [model.askedText, model.text]) if (text) model.keepRoom($("transfer-model").parentElement, line(text, true));
    say($("transfer-model"), model ? line(model.text, model.pending) : "");
    const s = syncRun();
    const align = s?.align ?? {};
    // The axis panel: interpolation is offered only for another axis in the same unit.
    $("transfer-axis").hidden = !(align.differs || align.units || align.reversed || align.refused);
    $("transfer-interpolate-label").hidden = !align.differs;
    $("transfer-interp-method-label").hidden = !align.differs;
    const reversedNote = align.reversed ? "The secondary axis runs the other way (the same points, high to low): its columns are put in the model's order; no value changes. " : "";
    say(
      $("transfer-axis-note"),
      align.units || !align.differs
      ? `${reversedNote}${align.refused ?? ""}`.trim()
      : align.refused !== undefined && $("transfer-interpolate").checked
        ? align.refused
        : `${align.refused ?? ""} Interpolating estimates the secondary values at the model's points with pw.interpolateAxis (cubic: MATLAB's not-a-knot spline; pchip; linear); it extrapolates nothing, but it changes the secondary data before the transfer maps them.`.trim(),
    );
    if (s) describeStandards(s);
    else describeStandards(null);
    const key = JSON.stringify([model?.modelKey, model?.pending, secondary?.digest, s?.key, host.hidden(), hidden()]);
    if (key === shownKey && !force) {
      chart?.render();
      return;
    }
    shownKey = key;
    render();
  }

  // Controls
  const openChosen = () => {
    const list = [...($("transfer-open").files ?? [])];
    $("transfer-open").value = "";
    openFiles(list);
  };
  $("transfer-open").addEventListener("change", openChosen);
  $("transfer-example").addEventListener("click", () => {
    if (running) return;
    start("simulate", {}, { studyKey: host.studyKey() });
  });
  $("transfer-run").addEventListener("click", () => {
    try {
      run();
    } catch (error) {
      $("transfer-status").className = "code-status fail";
      $("transfer-status").textContent = `The transfer could not start: ${error.code ? `${error.code}: ` : ""}${error.message}`;
    }
  });
  $("transfer-stop").addEventListener("click", () => stop());
  for (const id of ["transfer-method", "transfer-std-mode", "transfer-interp-method", "transfer-interpolate", "transfer-ds-bg", "transfer-same-response"]) {
    $(id).addEventListener("change", () => {
      syncControls();
      refresh(true);
    });
  }
  for (const id of ["transfer-std-count", "transfer-std-ids", "transfer-pds-window", "transfer-pds-components", "transfer-pds-pooling", "transfer-sst-components"]) {
    $(id).addEventListener("input", () => refresh(true));
  }
  $("transfer-standard").addEventListener("change", () => chart?.render());
  $("transfer-download-spectra").addEventListener("click", () => exportCsv("spectra"));
  $("transfer-download-predictions").addEventListener("click", () => exportCsv("predictions"));
  $("transfer-copy").addEventListener("click", async () => {
    const status = $("transfer-copy").nextElementSibling;
    try {
      await navigator.clipboard.writeText($("transfer-code").textContent);
      status.textContent = "Copied.";
    } catch {
      status.textContent = "Copying is blocked here; select the code and copy it by hand.";
    }
  });
  $("transfer-panel").addEventListener("toggle", () => {
    if ($("transfer-panel").open) chart?.render();
  });

  chart = new Chart($("chart-transfer"), {
    xLabel: () => result?.model.axisLabel ?? "",
    yLabel: () => result?.model.signal ?? "Signal",
    margin: { left: 58, right: 16, top: 12, bottom: 42 },
    draw: drawStandard,
  });

  // For the page checks (tools/check_page.mjs).
  globalThis.patworksTransfer = {
    running: () => running?.kind ?? null,
    lastSent: () => structuredClone(lastSent),
    secondary: () => (secondary ? { ids: [...secondary.dataset.ids], axis: Array.from(secondary.dataset.axis), name: secondary.name, digest: secondary.digest, prefix: secondary.prefix, attachRefused: secondary.attachRefused } : null),
    result: () =>
      result && {
        stale: stale(),
        standards: [...result.standards],
        scored: [...result.scored],
        label: result.label,
        rmsep: result.rmsep && !result.rmsep.error ? Object.fromEntries(Object.entries(result.rmsep).map(([k, v]) => [k, v ? { rmse: v.rmse, bias: v.bias, n: v.n ?? null } : null])) : (result.rmsep ?? null),
        untransferred: [...result.data.untransferred],
        transferred: [...result.data.transferred],
        secondaryIds: [...result.data.secondaryIds],
        primaryTest: result.data.primaryTest,
        warnings: [...result.data.warnings],
        axis: [...result.data.axis],
        transformedX: Array.from(result.data.transformedX),
        code: result.code,
        spectraCsv: spectraCsv(result),
        predictionsCsv: predictionsCsv(result),
      },
    parseIds: (text) => parseIds(text),
    slowWorker: (ms) => {
      testDelay = ms;
    },
    // Wait for RMSEP (computed when it may be shown).
    scored: () => scoring ?? Promise.resolve(),
  };

  syncControls();
  refresh(true);
  if ($("transfer-open").files.length) setTimeout(openChosen); // (chosen while this file still loaded)
  return { refresh: () => refresh(false), stop };
}

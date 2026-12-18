// The Preprocessing card: one block per slot of the page's preprocessing
// chain (spikes, baseline, scatter correction or normalisation, smoothing or
// derivative, scaling), each a select and that slot's few options, shown
// only when they apply. The card reads and writes the preprocessing token
// of analysis.js (parsePreprocess, preprocessToken); app.js owns the state
// and refits when the token changes.

import { PREPROCESS_CHOICES as C, parsePreprocess, preprocessToken, preprocessAxisProblem } from "./analysis.js";

const $ = (id) => document.getElementById(id);
const SUPERSCRIPT = (k) => String(k).replace(/\d/g, (d) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d]);
const odds = ([low, high]) => Array.from({ length: (high - low) / 2 + 1 }, (_, k) => low + 2 * k);
const EMPTY = () => ({ spikes: null, baseline: null, scatter: null, filter: null, scaling: null });

// The options a slot remembers while another method is chosen, so that
// switching away and back keeps them (and the defaults a first choice gets).
// Band and peak positions start from the window the first time (null).
const memory = {
  hampel: { window: 7, threshold: 3 },
  median: { window: 5 },
  detrend: { order: 2 },
  lambda: 5,
  asls: { p: 0.01 },
  emsc: { order: 2 },
  rnv: { percentile: 25 },
  band: null,
  peak: null,
  vector: { norm: 2 },
  range: { to: "minmax" },
  sg: { window: 15, order: 2, derivative: 1 },
  nw: { segment: 5, gap: 3, derivative: 1 },
  whittaker: { lambda: 3, scope: "spectrum" },
  mean: { window: 5 },
};

// The window the model uses: () => { axis, unit } (set by attachPreprocessingCard).
let windowOf = () => ({ axis: null, unit: "" });

function fill(id, values, label = String) {
  const select = $(id);
  select.replaceChildren(...values.map((value) => new Option(label(value), String(value))));
}

/** Show the option fields of the chosen methods only. */
function showOptions() {
  const spikes = $("pre-spikes").value;
  const baseline = $("pre-baseline").value;
  const scatter = $("pre-scatter").value;
  const filter = $("pre-filter").value;
  const show = (id, on) => {
    const field = $(id).closest("label");
    field.hidden = !on;
    $(id).disabled = !on;
  };
  show("pre-spike-window", spikes !== "none");
  show("pre-hampel-k", spikes === "hampel");
  show("pre-detrend-order", baseline === "detrend");
  show("pre-lambda", ["asls", "arpls", "airpls"].includes(baseline));
  show("pre-asls-p", baseline === "asls");
  show("pre-emsc-order", scatter === "emsc");
  show("pre-rnv-percentile", scatter === "rnv");
  show("pre-band-start", scatter === "band");
  show("pre-band-end", scatter === "band");
  show("pre-peak-point", scatter === "peak");
  show("pre-vector-norm", scatter === "vector");
  show("pre-range-to", scatter === "range");
  // The filter select names the method and the derivative: "sg0"-"sg2", "nw1", "nw2".
  for (const id of ["sg-window", "pre-sg-order"]) show(id, filter.startsWith("sg"));
  for (const id of ["pre-nw-segment", "pre-nw-gap"]) show(id, filter.startsWith("nw"));
  show("pre-whittaker-lambda", filter === "whittaker");
  show("pre-whittaker-scope", filter === "whittaker" && !/^\d+$/.test($("pre-whittaker-lambda").value));
  show("pre-mean-window", filter === "mean");
}

/** The SG window typed: rounded, odd, 5-51; an empty or unreadable field keeps the last. */
function sgWindow() {
  const typed = $("sg-window").value.trim();
  let window = typed === "" ? NaN : Math.round(Number(typed));
  if (!Number.isFinite(window)) window = memory.sg.window;
  const [low, high] = C.sgWindow;
  return Math.min(high, Math.max(low, window % 2 ? window : window + 1));
}

/** Sorted axis values of the window (empty when unknown). */
function windowValues() {
  const axis = windowOf().axis;
  return axis?.length ? Float64Array.from(axis).sort() : new Float64Array(0);
}

/** A position the grammar accepts: four decimals at most, inside its bound. */
const tidy = (value) => {
  const rounded = Number(value.toFixed(C.positionDecimals)) + 0;
  return Math.max(-C.positionLimit + 1, Math.min(C.positionLimit - 1, rounded));
};

/**
 * A typed band end or peak point: the axis value of the window nearest to
 * it (so a typed value outside the window comes back inside it); an empty
 * or unreadable field keeps `fallback`.
 */
function position(id, fallback) {
  const typed = $(id).value.trim();
  const value = typed === "" ? NaN : Number(typed);
  if (!Number.isFinite(value)) return fallback;
  const axis = windowValues();
  if (!axis.length) return tidy(value);
  let best = axis[0];
  for (const v of axis) if (Math.abs(v - value) < Math.abs(best - value)) best = v;
  return tidy(best);
}

/** First positions for the window: a band over its middle tenth, the point in its middle. */
function defaultPositions() {
  const axis = windowValues();
  if (!axis.length) return { band: { start: 0, end: 1 }, peak: { point: 0 } };
  const at = (fraction) => tidy(axis[Math.round(fraction * (axis.length - 1))]);
  const start = at(0.45);
  const end = at(0.55) > start ? at(0.55) : tidy(axis[axis.length - 1]);
  return { band: { start, end }, peak: { point: at(0.5) } };
}

/** The band typed: both ends on the window's axis, start below end. */
function bandTyped() {
  memory.band ??= defaultPositions().band;
  let start = position("pre-band-start", memory.band.start);
  let end = position("pre-band-end", memory.band.end);
  if (start > end) [start, end] = [end, start];
  if (start === end) ({ start, end } = memory.band.start < memory.band.end ? memory.band : defaultPositions().band);
  return { start, end };
}

/** The chain the card shows, read from its controls (and remembered). */
function readCard() {
  const number = (id) => Number($(id).value);
  const chain = EMPTY();
  const spikes = $("pre-spikes").value;
  if (spikes === "hampel") {
    memory.hampel = { window: number("pre-spike-window"), threshold: number("pre-hampel-k") };
    chain.spikes = { method: "hampel", ...memory.hampel };
  } else if (spikes === "median") {
    memory.median = { window: number("pre-spike-window") };
    chain.spikes = { method: "median", ...memory.median };
  }
  const baseline = $("pre-baseline").value;
  if (["asls", "arpls", "airpls"].includes(baseline)) memory.lambda = number("pre-lambda");
  if (baseline === "detrend") chain.baseline = { method: "detrend", order: (memory.detrend.order = number("pre-detrend-order")) };
  else if (baseline === "asls") chain.baseline = { method: "asls", lambda: memory.lambda, p: (memory.asls.p = number("pre-asls-p")) };
  else if (baseline === "arpls" || baseline === "airpls") chain.baseline = { method: baseline, lambda: memory.lambda };
  else if (baseline === "rubberband" || baseline === "linear") chain.baseline = { method: baseline };
  const scatter = $("pre-scatter").value;
  if (scatter === "snv" || scatter === "msc") chain.scatter = { method: scatter };
  else if (scatter === "emsc") chain.scatter = { method: "emsc", order: (memory.emsc.order = number("pre-emsc-order")) };
  else if (scatter === "rnv") chain.scatter = { method: "rnv", percentile: (memory.rnv.percentile = number("pre-rnv-percentile")) };
  else if (scatter === "band") {
    memory.band = bandTyped();
    chain.scatter = { method: "band", ...memory.band };
  } else if (scatter === "peak") {
    memory.peak ??= defaultPositions().peak;
    memory.peak = { point: position("pre-peak-point", memory.peak.point) };
    chain.scatter = { method: "peak", ...memory.peak };
  } else if (scatter === "vector") chain.scatter = { method: "vector", norm: (memory.vector.norm = number("pre-vector-norm")) };
  else if (scatter === "range") chain.scatter = { method: "range", to: (memory.range.to = $("pre-range-to").value) };
  const filter = $("pre-filter").value;
  const derivative = Number(filter.slice(2));
  if (filter.startsWith("sg")) {
    memory.sg = { window: sgWindow(), order: number("pre-sg-order"), derivative };
    // Show the window the model uses, even while the field has focus.
    $("sg-window").value = memory.sg.window;
    chain.filter = { method: "sg", ...memory.sg };
  } else if (filter.startsWith("nw")) {
    memory.nw = { segment: number("pre-nw-segment"), gap: number("pre-nw-gap"), derivative };
    chain.filter = { method: "nw", ...memory.nw };
  } else if (filter === "whittaker") {
    const lambda = $("pre-whittaker-lambda").value;
    memory.whittaker = /^\d+$/.test(lambda) ? { ...memory.whittaker, lambda: Number(lambda) } : { lambda, scope: $("pre-whittaker-scope").value };
    chain.filter = typeof memory.whittaker.lambda === "number" ? { method: "whittaker", lambda: memory.whittaker.lambda } : { method: "whittaker", ...memory.whittaker };
  } else if (filter === "mean") chain.filter = { method: "mean", window: (memory.mean.window = number("pre-mean-window")) };
  const scaling = $("pre-scaling").value;
  if (scaling === "autoscale" || scaling === "pareto") chain.scaling = { method: scaling };
  return chain;
}

/**
 * Put a token's chain on the card (an invalid token shows as "none"). With
 * the window the model uses ({ axis, unit }), a band or peak outside it is
 * marked invalid and the line under the card says why.
 */
export function showPreprocessing(token, model = "pls", where = windowOf()) {
  const chain = parsePreprocess(token) ?? EMPTY();
  const k = chain.spikes;
  if (k) memory[k.method] = k.method === "hampel" ? { window: k.window, threshold: k.threshold } : { window: k.window };
  const b = chain.baseline;
  if (b?.order !== undefined) memory.detrend.order = b.order;
  if (b?.lambda !== undefined) memory.lambda = b.lambda;
  if (b?.p !== undefined) memory.asls.p = b.p;
  const s = chain.scatter;
  if (s?.method === "emsc") memory.emsc.order = s.order;
  if (s?.method === "rnv") memory.rnv.percentile = s.percentile;
  if (s?.method === "band") memory.band = { start: s.start, end: s.end };
  if (s?.method === "peak") memory.peak = { point: s.point };
  if (s?.method === "vector") memory.vector.norm = s.norm;
  if (s?.method === "range") memory.range.to = s.to;
  const f = chain.filter;
  if (f?.method === "sg") memory.sg = { window: f.window, order: f.order, derivative: f.derivative };
  if (f?.method === "nw") memory.nw = { segment: f.segment, gap: f.gap, derivative: f.derivative };
  if (f?.method === "whittaker") memory.whittaker = typeof f.lambda === "number" ? { ...memory.whittaker, lambda: f.lambda } : { lambda: f.lambda, scope: f.scope };
  if (f?.method === "mean") memory.mean.window = f.window;
  $("pre-spikes").value = k?.method ?? "none";
  $("pre-baseline").value = b?.method ?? "none";
  $("pre-scatter").value = s?.method ?? "none";
  $("pre-filter").value = !f ? "none" : f.method === "sg" || f.method === "nw" ? `${f.method}${f.derivative}` : f.method;
  $("pre-scaling").value = chain.scaling?.method ?? "none";
  $("pre-spike-window").value = String((k ?? memory.hampel).window);
  $("pre-hampel-k").value = String(memory.hampel.threshold);
  $("pre-detrend-order").value = String(memory.detrend.order);
  $("pre-lambda").value = String(memory.lambda);
  $("pre-asls-p").value = String(memory.asls.p);
  $("pre-emsc-order").value = String(memory.emsc.order);
  $("pre-rnv-percentile").value = String(memory.rnv.percentile);
  const positions = memory.band && memory.peak ? null : defaultPositions();
  // Never overwrite a field being typed in (a refit can finish meanwhile).
  const put = (id, value) => document.activeElement !== $(id) && ($(id).value = String(value));
  put("pre-band-start", (memory.band ?? positions.band).start);
  put("pre-band-end", (memory.band ?? positions.band).end);
  put("pre-peak-point", (memory.peak ?? positions.peak).point);
  $("pre-vector-norm").value = String(memory.vector.norm);
  $("pre-range-to").value = memory.range.to;
  put("sg-window", memory.sg.window);
  $("pre-sg-order").value = String(memory.sg.order);
  $("pre-nw-segment").value = String(memory.nw.segment);
  $("pre-nw-gap").value = String(memory.nw.gap);
  $("pre-whittaker-lambda").value = String(memory.whittaker.lambda);
  $("pre-whittaker-scope").value = memory.whittaker.scope;
  $("pre-mean-window").value = String(memory.mean.window);
  showOptions();
  // A band or peak outside the window: the step is marked and the summary says why.
  const problem = preprocessAxisProblem(token, where?.axis, where?.unit ?? "");
  for (const id of ["pre-band-start", "pre-band-end", "pre-peak-point"]) {
    if (problem && !$(id).disabled) $(id).setAttribute("aria-invalid", "true");
    else $(id).removeAttribute("aria-invalid");
  }
  $("prep-card").classList.toggle("prep-invalid", Boolean(problem));
  $("prep-summary").textContent = problem ? `Not fitted: ${problem}` : chainSummary(token, model, where?.unit ?? "");
}

const MODEL_WORDS = { pls: "PLS", pcr: "PCR" };

const ORDINAL = { 1: "1st", 2: "2nd" };

/** "A", "A and B", "A, B and C". */
const listed = (items) => (items.length > 2 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items.join(" and "));

/** One line in plain words: the steps in order, the model, and what is refitted in every fold. */
export function chainSummary(token, model = "pls", unit = "") {
  const chain = parsePreprocess(token);
  if (!chain) return "";
  const u = unit ? ` ${unit}` : "";
  const steps = [];
  const k = chain.spikes;
  if (k?.method === "hampel") steps.push(`Hampel spike filter (window ${k.window}, k ${k.threshold} robust SD)`);
  if (k?.method === "median") steps.push(`median spike filter (window ${k.window})`);
  const b = chain.baseline;
  if (b?.method === "detrend") steps.push(`detrend (order ${b.order})`);
  if (b?.method === "asls") steps.push(`AsLS baseline (λ 10${SUPERSCRIPT(b.lambda)}, p ${b.p})`);
  if (b?.method === "arpls") steps.push(`ArPLS baseline (λ 10${SUPERSCRIPT(b.lambda)})`);
  if (b?.method === "airpls") steps.push(`AirPLS baseline (λ 10${SUPERSCRIPT(b.lambda)})`);
  if (b?.method === "rubberband") steps.push("rubber-band baseline");
  if (b?.method === "linear") steps.push("linear baseline (through the end points)");
  const s = chain.scatter;
  if (s?.method === "snv" || s?.method === "msc") steps.push(s.method.toUpperCase());
  if (s?.method === "emsc") steps.push(`EMSC (order ${s.order})`);
  if (s?.method === "rnv") steps.push(`RNV (${s.percentile}th percentile)`);
  if (s?.method === "band") steps.push(`band normalisation (mean over ${s.start}–${s.end}${u})`);
  if (s?.method === "peak") steps.push(`peak normalisation (at ${s.point}${u})`);
  if (s?.method === "vector") steps.push(`vector normalisation (L${s.norm})`);
  if (s?.method === "range") steps.push(s.to === "minmax" ? "range normalisation (to 0–1)" : "range normalisation (maximum 1)");
  const f = chain.filter;
  if (f?.method === "sg") steps.push(`Savitzky–Golay ${f.derivative ? `${ORDINAL[f.derivative]} derivative` : "smoothing"} (${f.window} points, order ${f.order})`);
  if (f?.method === "nw") steps.push(`Norris–Williams ${ORDINAL[f.derivative]} derivative (segment ${f.segment}, gap ${f.gap})`);
  if (f?.method === "whittaker") {
    const how = typeof f.lambda === "string" ? f.lambda.toUpperCase() : "";
    steps.push(`Whittaker smoothing (${typeof f.lambda === "number" ? `λ 10${SUPERSCRIPT(f.lambda)}` : f.scope === "calibration" ? `one λ chosen by ${how} on the calibration rows` : `λ chosen by ${how} for each spectrum`})`);
  }
  if (f?.method === "mean") steps.push(`moving-mean smoothing (${f.window} points)`);
  steps.push(chain.scaling?.method === "autoscale" ? "autoscaling" : chain.scaling?.method === "pareto" ? "Pareto scaling" : "mean-centring", MODEL_WORDS[model] ?? model);
  const refitted = [
    ...(s?.method === "msc" || s?.method === "emsc" ? [s.method.toUpperCase()] : []),
    ...(f?.method === "whittaker" && f.scope === "calibration" ? ["the Whittaker λ"] : []),
    ...(chain.scaling ? ["the scaling"] : []),
  ];
  const sentence = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
  const text = `${chain.spikes || chain.baseline || chain.scatter || chain.filter ? "" : "Raw spectra, "}${steps.join(", then ")}.`;
  // What a step cannot take: SNV, MSC, EMSC and min-max range normalisation
  // are undefined for a flat spectrum, vector normalisation for an all-zero
  // one, division by the maximum for a maximum of 0: the fit is refused (an
  // excluded one gets no prediction). A band or peak value of 0 divides by 1, as in PATworks.
  const note =
    {
      snv: " SNV refuses flat spectra.",
      msc: " MSC refuses flat spectra.",
      emsc: " EMSC refuses flat spectra.",
      vector: " Vector normalisation refuses an all-zero spectrum.",
      band: " A spectrum whose band mean is 0 is left undivided.",
      peak: " A spectrum that is 0 at the point is left undivided.",
    }[s?.method] ?? (s?.method === "range" ? (s.to === "minmax" ? " Range normalisation refuses flat spectra." : " Range normalisation refuses a spectrum whose maximum is 0.") : "");
  return `${sentence(text)}${refitted.length ? ` ${sentence(listed(refitted))} ${refitted.length > 1 ? "are" : "is"} refitted in each CV fold.` : ""}${note}`;
}

/**
 * Fill the option lists and call `onChange(token)` whenever the card's chain
 * changes. `where()` gives the window the model uses, { axis, unit }: band
 * and peak positions start inside it and typed ones snap to its axis.
 */
export function attachPreprocessingCard(onChange, where = null) {
  if (where) windowOf = where;
  fill("pre-spike-window", odds(C.spikeWindow));
  fill("pre-hampel-k", C.hampelThresholds);
  fill("pre-detrend-order", C.detrendOrders);
  fill("pre-lambda", C.lambdaExponents, (k) => `10${SUPERSCRIPT(k)}`);
  fill("pre-asls-p", C.aslsP);
  fill("pre-emsc-order", C.emscOrders);
  fill("pre-rnv-percentile", C.rnvPercentiles);
  fill("pre-vector-norm", C.vectorNorms, (n) => `L${n}`);
  fill("pre-sg-order", C.sgOrders);
  fill("pre-nw-segment", odds(C.nwSize));
  fill("pre-nw-gap", odds(C.nwSize));
  fill("pre-whittaker-lambda", [...C.whittakerExponents, "gcv", "cv"], (k) => (typeof k === "number" ? `10${SUPERSCRIPT(k)}` : k.toUpperCase()));
  fill("pre-mean-window", odds(C.meanWindow));
  // Hampel and the median share the window field; each keeps its own.
  $("pre-spikes").addEventListener("change", () => {
    const method = $("pre-spikes").value;
    if (method !== "none") $("pre-spike-window").value = String(memory[method].window);
  });
  const changed = () => {
    showOptions();
    onChange(preprocessToken(readCard()));
  };
  for (const id of [
    "pre-spikes", "pre-spike-window", "pre-hampel-k",
    "pre-baseline", "pre-detrend-order", "pre-lambda", "pre-asls-p",
    "pre-scatter", "pre-emsc-order", "pre-rnv-percentile", "pre-band-start", "pre-band-end", "pre-peak-point", "pre-vector-norm", "pre-range-to",
    "pre-filter", "sg-window", "pre-sg-order", "pre-nw-segment", "pre-nw-gap", "pre-whittaker-lambda", "pre-whittaker-scope", "pre-mean-window",
    "pre-scaling",
  ]) {
    $(id).addEventListener("change", changed);
  }
}

// The Preprocessing card: one row per slot of the page's preprocessing chain
// (baseline, scatter correction, smoothing or derivative, scaling), each a
// select and that slot's few options, shown only when they apply. The card
// reads and writes the preprocessing token of analysis.js (parsePreprocess,
// preprocessToken); app.js owns the state and refits when the token changes.

import { PREPROCESS_CHOICES as C, parsePreprocess, preprocessToken } from "./analysis.js";

const $ = (id) => document.getElementById(id);
const SUPERSCRIPT = (k) => String(k).replace(/\d/g, (d) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d]);
const odds = ([low, high]) => Array.from({ length: (high - low) / 2 + 1 }, (_, k) => low + 2 * k);

// The options a slot remembers while another method is chosen, so that
// switching away and back keeps them (and the defaults a first choice gets).
const memory = {
  detrend: { order: 2 },
  lambda: 5,
  asls: { p: 0.01 },
  emsc: { order: 2 },
  rnv: { percentile: 25 },
  sg: { window: 15, order: 2, derivative: 1 },
  nw: { segment: 5, gap: 3, derivative: 1 },
};

function fill(id, values, label = String) {
  const select = $(id);
  select.replaceChildren(...values.map((value) => new Option(label(value), String(value))));
}

/** Show the option fields of the chosen methods only. */
function showOptions() {
  const baseline = $("pre-baseline").value;
  const scatter = $("pre-scatter").value;
  const filter = $("pre-filter").value;
  const show = (id, on) => {
    const field = $(id).closest("label");
    field.hidden = !on;
    $(id).disabled = !on;
  };
  show("pre-detrend-order", baseline === "detrend");
  show("pre-lambda", ["asls", "arpls", "airpls"].includes(baseline));
  show("pre-asls-p", baseline === "asls");
  show("pre-emsc-order", scatter === "emsc");
  show("pre-rnv-percentile", scatter === "rnv");
  for (const id of ["pre-sg-derivative", "sg-window", "pre-sg-order"]) show(id, filter === "sg");
  for (const id of ["pre-nw-derivative", "pre-nw-segment", "pre-nw-gap"]) show(id, filter === "nw");
}

/** The SG window typed: rounded, odd, 5-51; an empty or unreadable field keeps the last. */
function sgWindow() {
  const typed = $("sg-window").value.trim();
  let window = typed === "" ? NaN : Math.round(Number(typed));
  if (!Number.isFinite(window)) window = memory.sg.window;
  const [low, high] = C.sgWindow;
  return Math.min(high, Math.max(low, window % 2 ? window : window + 1));
}

/** The chain the card shows, read from its controls (and remembered). */
function readCard() {
  const number = (id) => Number($(id).value);
  const chain = { baseline: null, scatter: null, filter: null, scaling: null };
  const baseline = $("pre-baseline").value;
  if (["asls", "arpls", "airpls"].includes(baseline)) memory.lambda = number("pre-lambda");
  if (baseline === "detrend") chain.baseline = { method: "detrend", order: (memory.detrend.order = number("pre-detrend-order")) };
  else if (baseline === "asls") chain.baseline = { method: "asls", lambda: memory.lambda, p: (memory.asls.p = number("pre-asls-p")) };
  else if (baseline === "arpls" || baseline === "airpls") chain.baseline = { method: baseline, lambda: memory.lambda };
  else if (baseline === "rubberband") chain.baseline = { method: "rubberband" };
  const scatter = $("pre-scatter").value;
  if (scatter === "snv" || scatter === "msc") chain.scatter = { method: scatter };
  else if (scatter === "emsc") chain.scatter = { method: "emsc", order: (memory.emsc.order = number("pre-emsc-order")) };
  else if (scatter === "rnv") chain.scatter = { method: "rnv", percentile: (memory.rnv.percentile = number("pre-rnv-percentile")) };
  const filter = $("pre-filter").value;
  if (filter === "sg") {
    memory.sg = { window: sgWindow(), order: number("pre-sg-order"), derivative: number("pre-sg-derivative") };
    // Show the window the model uses, even while the field has focus.
    $("sg-window").value = memory.sg.window;
    chain.filter = { method: "sg", ...memory.sg };
  } else if (filter === "nw") {
    memory.nw = { segment: number("pre-nw-segment"), gap: number("pre-nw-gap"), derivative: number("pre-nw-derivative") };
    chain.filter = { method: "nw", ...memory.nw };
  }
  const scaling = $("pre-scaling").value;
  if (scaling === "autoscale" || scaling === "pareto") chain.scaling = { method: scaling };
  return chain;
}

/** Put a token's chain on the card (an invalid token shows as "none"). */
export function showPreprocessing(token, model = "pls") {
  const chain = parsePreprocess(token) ?? { baseline: null, scatter: null, filter: null, scaling: null };
  const b = chain.baseline;
  if (b?.order !== undefined) memory.detrend.order = b.order;
  if (b?.lambda !== undefined) memory.lambda = b.lambda;
  if (b?.p !== undefined) memory.asls.p = b.p;
  if (chain.scatter?.method === "emsc") memory.emsc.order = chain.scatter.order;
  if (chain.scatter?.method === "rnv") memory.rnv.percentile = chain.scatter.percentile;
  if (chain.filter?.method === "sg") memory.sg = { window: chain.filter.window, order: chain.filter.order, derivative: chain.filter.derivative };
  if (chain.filter?.method === "nw") memory.nw = { segment: chain.filter.segment, gap: chain.filter.gap, derivative: chain.filter.derivative };
  $("pre-baseline").value = b?.method ?? "none";
  $("pre-scatter").value = chain.scatter?.method ?? "none";
  $("pre-filter").value = chain.filter?.method ?? "none";
  $("pre-scaling").value = chain.scaling?.method ?? "none";
  $("pre-detrend-order").value = String(memory.detrend.order);
  $("pre-lambda").value = String(memory.lambda);
  $("pre-asls-p").value = String(memory.asls.p);
  $("pre-emsc-order").value = String(memory.emsc.order);
  $("pre-rnv-percentile").value = String(memory.rnv.percentile);
  // Never overwrite a field being typed in (a refit can finish meanwhile).
  if (document.activeElement !== $("sg-window")) $("sg-window").value = String(memory.sg.window);
  $("pre-sg-order").value = String(memory.sg.order);
  $("pre-sg-derivative").value = String(memory.sg.derivative);
  $("pre-nw-segment").value = String(memory.nw.segment);
  $("pre-nw-gap").value = String(memory.nw.gap);
  $("pre-nw-derivative").value = String(memory.nw.derivative);
  showOptions();
  $("prep-summary").textContent = chainSummary(token, model);
}

const MODEL_WORDS = { pls: "PLS", pcr: "PCR" };

const ORDINAL = { 1: "1st", 2: "2nd" };

/** One line in plain words: the steps in order, the model, and what is refitted in every fold. */
export function chainSummary(token, model = "pls") {
  const chain = parsePreprocess(token);
  if (!chain) return "";
  const steps = [];
  const b = chain.baseline;
  if (b?.method === "detrend") steps.push(`detrend (polynomial of order ${b.order})`);
  if (b?.method === "asls") steps.push(`AsLS baseline (λ 10${SUPERSCRIPT(b.lambda)}, p ${b.p})`);
  if (b?.method === "arpls") steps.push(`ArPLS baseline (λ 10${SUPERSCRIPT(b.lambda)})`);
  if (b?.method === "airpls") steps.push(`AirPLS baseline (λ 10${SUPERSCRIPT(b.lambda)})`);
  if (b?.method === "rubberband") steps.push("rubber-band baseline");
  const s = chain.scatter;
  if (s?.method === "snv" || s?.method === "msc") steps.push(s.method.toUpperCase());
  if (s?.method === "emsc") steps.push(`EMSC (order ${s.order})`);
  if (s?.method === "rnv") steps.push(`RNV (${s.percentile}th percentile)`);
  const f = chain.filter;
  if (f?.method === "sg") steps.push(f.derivative ? `${ORDINAL[f.derivative]} derivative (Savitzky–Golay, ${f.window} points, order ${f.order})` : `smoothing (Savitzky–Golay, ${f.window} points, order ${f.order})`);
  if (f?.method === "nw") steps.push(`${ORDINAL[f.derivative]} derivative (Norris–Williams, segment ${f.segment}, gap ${f.gap})`);
  steps.push(chain.scaling?.method === "autoscale" ? "autoscaling" : chain.scaling?.method === "pareto" ? "Pareto scaling" : "mean-centring", MODEL_WORDS[model] ?? model);
  const refitted = [...(s?.method === "msc" || s?.method === "emsc" ? [s.method.toUpperCase()] : []), ...(chain.scaling ? ["the scaling"] : [])];
  const text = `${chain.baseline || chain.scatter || chain.filter ? "" : "Raw spectra, "}${steps.join(", then ")}.`;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${refitted.length ? ` ${refitted.join(" and ")} ${refitted.length > 1 ? "are" : "is"} refitted in every cross-validation fold.` : ""}`;
}

/** Fill the option lists and call `onChange(token)` whenever the card's chain changes. */
export function attachPreprocessingCard(onChange) {
  fill("pre-detrend-order", C.detrendOrders);
  fill("pre-lambda", C.lambdaExponents, (k) => `10${SUPERSCRIPT(k)}`);
  fill("pre-asls-p", C.aslsP);
  fill("pre-emsc-order", C.emscOrders);
  fill("pre-rnv-percentile", C.rnvPercentiles);
  fill("pre-sg-order", C.sgOrders);
  fill("pre-nw-segment", odds(C.nwSize));
  fill("pre-nw-gap", odds(C.nwSize));
  const changed = () => {
    showOptions();
    onChange(preprocessToken(readCard()));
  };
  for (const id of ["pre-baseline", "pre-detrend-order", "pre-lambda", "pre-asls-p", "pre-scatter", "pre-emsc-order", "pre-rnv-percentile", "pre-filter", "pre-sg-derivative", "pre-sg-order", "pre-nw-derivative", "pre-nw-segment", "pre-nw-gap", "pre-scaling", "sg-window"]) {
    $(id).addEventListener("change", changed);
  }
}

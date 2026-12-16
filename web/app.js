// PATworks Online: page logic. Numerical work happens in analysis.js, which
// calls the WebAssembly module; this file owns the controls, the five linked
// charts and the tables.

import init, * as wasm from "./pkg/patworks_wasm.js";
import { analyze, prepareStudy, nearestIndex } from "./analysis.js";
import { Chart, marker, padded, rampColor, rampGradient, readTheme } from "./plot.js";

const MAX_COMPONENTS = 10;
const PCA_COMPONENTS = 6;
const MIN_WINDOW_COLUMNS = 10;
const CV_LABELS = { venetian: "venetian blinds", contiguous: "contiguous blocks", kfold: "shuffled k-fold", loo: "leave-one-out" };

const $ = (id) => document.getElementById(id);

const state = {
  preprocess: "snv",
  from: 400,
  to: 2250,
  cvMethod: "venetian",
  folds: 5,
  seed: 7201,
  lv: "auto",
  pcX: 1,
  pcY: 2,
  view: "raw",
  showTest: true,
};

let study = null;
let result = null;
let hover = null; // { set: "cal" | "test", index, column? }
let hoverLv = null;
let hoverCoef = null;
let extractRange = [0, 1];
const charts = {};

// ---------------------------------------------------------------- helpers

const fixed = (value, digits = 3) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
const signed = (value, digits = 3) => (value >= 0 ? "+" : "−") + Math.abs(value).toFixed(digits);
const setName = (set) => (set === "cal" ? "Calibration" : "Test");
const extractOf = (set, index) => (set === "cal" ? study.cal.y[index] : study.test.y[index]);
const extractFraction = (value) => (value - extractRange[0]) / (extractRange[1] - extractRange[0]);
const visibleSets = () => (state.showTest ? ["cal", "test"] : ["cal"]);

function showError(title, detail) {
  const box = $("error");
  if (!title) {
    box.hidden = true;
    return;
  }
  box.replaceChildren();
  const strong = document.createElement("strong");
  strong.textContent = title;
  const text = document.createElement("span");
  text.textContent = detail;
  box.append(strong, text);
  box.hidden = false;
}

const tooltip = $("tooltip");

/** rows: [label, value, keyColour?]. Text only: labels never become HTML. */
function showTip(position, title, rows) {
  tooltip.replaceChildren();
  const head = document.createElement("div");
  head.className = "tip-title";
  head.textContent = title;
  tooltip.append(head);
  for (const [label, value, colour] of rows) {
    const row = document.createElement("div");
    row.className = "tip-row";
    const name = document.createElement("span");
    if (colour) {
      const key = document.createElement("i");
      key.className = "tip-key";
      key.style.background = colour;
      name.append(key);
    }
    name.append(label);
    const strong = document.createElement("strong");
    strong.textContent = value;
    row.append(name, strong);
    tooltip.append(row);
  }
  tooltip.hidden = false;
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  let left = position.clientX + 14;
  let top = position.clientY + 14;
  if (left + width > window.innerWidth - 8) left = position.clientX - width - 14;
  if (top + height > window.innerHeight - 8) top = position.clientY - height - 14;
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${Math.max(8, top)}px`;
}

function hideTip() {
  tooltip.hidden = true;
}

function setHover(next) {
  hover = next;
  for (const chart of Object.values(charts)) chart.paint();
}

function clearHover() {
  hideTip();
  hoverLv = null;
  hoverCoef = null;
  setHover(null);
}

// ---------------------------------------------------------------- compute

function compute() {
  const first = nearestIndex(study.axis, state.from);
  const last = nearestIndex(study.axis, state.to) + 1;
  try {
    result = analyze(wasm, study, {
      first,
      last,
      preprocess: state.preprocess,
      cv: { method: state.cvMethod, folds: state.folds, blockSize: 1, seed: state.seed },
      maxComponents: MAX_COMPONENTS,
      numComponents: state.lv,
      pcaComponents: PCA_COMPONENTS,
    });
    showError(null);
  } catch (error) {
    showError("The model could not be fitted.", ` ${error.message} Change the settings above and it will be fitted again.`);
    return;
  }
  update();
  window.claude?.hot?.snapshot?.(() => ({ ...state }));
}

function setWindow(from, to) {
  let first = nearestIndex(study.axis, Math.min(from, to));
  let last = nearestIndex(study.axis, Math.max(from, to));
  if (last - first + 1 < MIN_WINDOW_COLUMNS) {
    const centre = Math.round((first + last) / 2);
    first = Math.max(0, Math.min(study.axis.length - MIN_WINDOW_COLUMNS, centre - MIN_WINDOW_COLUMNS / 2));
    last = first + MIN_WINDOW_COLUMNS - 1;
  }
  state.from = study.axis[first];
  state.to = study.axis[last];
  compute();
}

// ---------------------------------------------------------------- update

function update() {
  const { cv, pls, pca, timings } = result;
  const lv = pls.numComponents;
  const t = (key) => timings[key].toFixed(1);
  $("engine").textContent =
    `Computed in ${t("total")} ms: CV ${t("crossValidation")}, PLS ${t("pls")}, PCA ${t("pca")} · patworks-wasm ${wasm.version()}`;

  $("tile-lv").textContent = String(lv);
  $("tile-lv-note").textContent =
    state.lv === "auto" ? `lowest RMSECV of 1–${pls.maxComponents}` : `set by you; lowest RMSECV at ${cv.best}`;
  $("tile-rmsec").textContent = fixed(cv.rmsec[lv - 1]);
  $("tile-rmsecv").textContent = fixed(cv.rmsecv[lv - 1]);
  $("tile-rmsecv-note").textContent =
    state.cvMethod === "loo" ? "% Plato, leave-one-out" : `% Plato, ${cv.numFolds} ${CV_LABELS[state.cvMethod]}`;
  $("tile-rmsep").textContent = fixed(pls.rmsep[lv - 1]);
  $("tile-r2").textContent = fixed(pls.r2Test[lv - 1]);
  $("tile-bias").textContent = `bias ${signed(pls.biasTest[lv - 1])} % Plato`;

  const corrected = state.preprocess === "snv" ? "SNV-corrected" : "raw";
  $("predicted-hint").textContent =
    `${lv} latent variable${lv > 1 ? "s" : ""}. Each calibration beer is predicted by a model that did not see it.`;
  const share = 100 * (pca.explainedVarianceRatio[state.pcX - 1] + pca.explainedVarianceRatio[state.pcY - 1]);
  $("pca-hint").textContent =
    `Coloured by original extract. These two components hold ${share.toFixed(1)} % of the variance of the ${corrected} spectra.`;
  $("coef-hint").textContent =
    `${lv} latent variable${lv > 1 ? "s" : ""}, applied to the ${corrected} spectra, ${state.from}–${state.to} nm.`;
  $("spectra-hint").textContent =
    state.view === "raw"
      ? "Drag across the plot to choose the wavelength window. Double-click for the full range. Above about 1330 nm water absorbs nearly all the light."
      : `What the model sees: ${result.p} variables, ${state.from}–${state.to} nm, ${corrected}. Drag to narrow the window; double-click for the full range.`;

  syncControls();
  updateTables();
  renderAll();
}

function syncControls() {
  const { cv, pls } = result;
  $(`preprocess-${state.preprocess}`).checked = true;
  $(`view-${state.view}`).checked = true;
  $("show-test").checked = state.showTest;
  $("window-from").value = state.from;
  $("window-to").value = state.to;
  for (const button of document.querySelectorAll("button.preset")) {
    const active = Number(button.dataset.from) === state.from && Number(button.dataset.to) === state.to;
    button.setAttribute("aria-pressed", String(active));
  }
  $("cv-method").value = state.cvMethod;
  $("cv-folds").value = state.folds;
  $("cv-folds").disabled = state.cvMethod === "loo";
  $("cv-seed").value = state.seed;
  $("cv-seed-label").hidden = state.cvMethod !== "kfold";

  const select = $("lv");
  select.replaceChildren(new Option(`Lowest RMSECV (${cv.best})`, "auto"));
  for (let k = 1; k <= pls.maxComponents; k++) select.add(new Option(String(k), String(k)));
  select.value = state.lv === "auto" ? "auto" : String(pls.numComponents);

  for (const [id, key] of [["pc-x", "pcX"], ["pc-y", "pcY"]]) {
    const pc = $(id);
    pc.replaceChildren();
    for (let k = 1; k <= result.pca.numComponents; k++) pc.add(new Option(`PC${k}`, String(k)));
    state[key] = Math.min(state[key], result.pca.numComponents);
    pc.value = String(state[key]);
  }

  const dark = readTheme(document.documentElement).dark;
  $("ramp").style.background = rampGradient(dark);
  $("ramp-min").textContent = extractRange[0].toFixed(1);
  $("ramp-max").textContent = extractRange[1].toFixed(1);
}

function fillTable(table, header, rows, selected = -1) {
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  for (const text of header) {
    const th = document.createElement("th");
    th.textContent = text;
    head.append(th);
  }
  const body = table.createTBody();
  rows.forEach((cells, index) => {
    const row = body.insertRow();
    if (index === selected) row.className = "selected";
    for (const text of cells) row.insertCell().textContent = text;
  });
}

function updateTables() {
  const { cv, pls } = result;
  const lv = pls.numComponents;
  let cumulativeX = 0;
  let cumulativeY = 0;
  const rows = [];
  for (let a = 0; a < pls.maxComponents; a++) {
    cumulativeX += pls.explainedX[a];
    cumulativeY += pls.explainedY[a];
    rows.push([
      String(a + 1),
      fixed(cv.rmsec[a], 4),
      fixed(cv.rmsecv[a], 4),
      fixed(cv.r2cv[a], 4),
      signed(cv.biasCv[a], 4),
      (100 * cumulativeX).toFixed(2),
      (100 * cumulativeY).toFixed(2),
    ]);
  }
  fillTable(
    $("table-lv"),
    ["Latent variables", "RMSEC", "RMSECV", "R² CV", "Bias CV", "X variance, cumulative %", "y variance, cumulative %"],
    rows,
    lv - 1,
  );
  const predicted = pls.predicted[lv - 1];
  fillTable(
    $("table-test"),
    ["Test beer", "Measured, % Plato", "Predicted, % Plato", "Residual"],
    Array.from(result.yTest, (y, i) => [String(i + 1), y.toFixed(2), predicted[i].toFixed(3), signed(predicted[i] - y)]),
  );
}

// ---------------------------------------------------------------- spectra

function spectraSource() {
  if (state.view === "raw") {
    return { axis: study.axis, cols: study.axis.length, cal: study.cal.X.data, test: study.test.X.data };
  }
  return { axis: result.axis, cols: result.p, cal: result.X, test: result.XTest };
}

function strokeSpectrum(ctx, chart, source, set, index) {
  const data = source[set];
  const offset = index * source.cols;
  ctx.beginPath();
  for (let j = 0; j < source.cols; j++) {
    const x = chart.sx(source.axis[j]);
    const y = chart.sy(data[offset + j]);
    if (j === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function drawSpectra(ctx, chart) {
  const source = spectraSource();
  const theme = chart.theme;
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.globalAlpha = 0.9;
  for (const set of visibleSets()) {
    const count = set === "cal" ? result.n : result.nTest;
    ctx.setLineDash(set === "test" ? [5, 3] : []);
    for (let i = 0; i < count; i++) {
      ctx.strokeStyle = rampColor(extractFraction(extractOf(set, i)), theme.dark);
      strokeSpectrum(ctx, chart, source, set, i);
    }
  }
  ctx.setLineDash([]);
  if (state.view === "raw") {
    // Dim what the model does not use and mark the window edges.
    const p = chart.plot;
    const left = chart.sx(state.from);
    const right = chart.sx(state.to);
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = theme.surface;
    ctx.fillRect(p.x, p.y, Math.max(0, left - p.x), p.h);
    ctx.fillRect(right, p.y, Math.max(0, p.x + p.w - right), p.h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = theme.ink2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const x of [left, right]) {
      ctx.moveTo(Math.round(x) + 0.5, p.y);
      ctx.lineTo(Math.round(x) + 0.5, p.y + p.h);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function overlaySpectra(ctx, chart) {
  if (!hover || (hover.set === "test" && !state.showTest)) return;
  const source = spectraSource();
  const p = chart.plot;
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.x, p.y, p.w, p.h);
  ctx.clip();
  ctx.lineJoin = "round";
  ctx.strokeStyle = chart.theme.surface;
  ctx.lineWidth = 5;
  strokeSpectrum(ctx, chart, source, hover.set, hover.index);
  ctx.strokeStyle = chart.theme.ink;
  ctx.lineWidth = 2;
  strokeSpectrum(ctx, chart, source, hover.set, hover.index);
  if (hover.column !== undefined && hover.column < source.cols) {
    const value = source[hover.set][hover.index * source.cols + hover.column];
    marker(ctx, "circle", chart.sx(source.axis[hover.column]), chart.sy(value), 4, chart.theme.ink, chart.theme.surface);
  }
  ctx.restore();
}

function hoverSpectra(position, chart) {
  if (!position.inside) return clearHover();
  const source = spectraSource();
  const column = nearestIndex(source.axis, position.x);
  let best = null;
  for (const set of visibleSets()) {
    const count = set === "cal" ? result.n : result.nTest;
    for (let i = 0; i < count; i++) {
      const distance = Math.abs(chart.sy(source[set][i * source.cols + column]) - position.py);
      if (!best || distance < best.distance) best = { set, index: i, distance };
    }
  }
  if (!best || best.distance > 28) return clearHover();
  const value = source[best.set][best.index * source.cols + column];
  const modelled = state.view === "model" && state.preprocess === "snv";
  showTip(position, `${setName(best.set)} beer ${best.index + 1}`, [
    ["Original extract", `${extractOf(best.set, best.index).toFixed(2)} % Plato`],
    ["Wavelength", `${source.axis[column]} nm`],
    [modelled ? "SNV intensity" : "Absorbance", value.toFixed(4)],
  ]);
  setHover({ set: best.set, index: best.index, column });
}

// ---------------------------------------------------------------- RMSE curve

function drawRmse(ctx, chart) {
  const { cv, pls } = result;
  const series = [[cv.rmsec, chart.theme.series1], [cv.rmsecv, chart.theme.series2]];
  for (const [values, colour] of series) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let a = 0; a < pls.maxComponents; a++) {
      const x = chart.sx(a + 1);
      const y = chart.sy(values[a]);
      if (a === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    for (let a = 0; a < pls.maxComponents; a++) {
      marker(ctx, "circle", chart.sx(a + 1), chart.sy(values[a]), 4, colour, chart.theme.surface);
    }
  }
}

function overlayRmse(ctx, chart) {
  const { cv, pls } = result;
  const theme = chart.theme;
  const p = chart.plot;
  const lv = pls.numComponents;

  // The model in use: hairline and ringed RMSECV point.
  const x = Math.round(chart.sx(lv)) + 0.5;
  ctx.strokeStyle = theme.ink2;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, p.y);
  ctx.lineTo(x, p.y + p.h);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(chart.sx(lv), chart.sy(cv.rmsecv[lv - 1]), 7.5, 0, 2 * Math.PI);
  ctx.strokeStyle = theme.ink;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.font = `12px ${theme.font}`;
  ctx.fillStyle = theme.ink;
  ctx.textBaseline = "top";
  const nearRight = chart.sx(lv) > p.x + p.w - 70;
  ctx.textAlign = nearRight ? "right" : "left";
  ctx.fillText(`${lv} in use`, chart.sx(lv) + (nearRight ? -6 : 6), p.y + 2);

  if (hoverLv && hoverLv !== lv) {
    const hx = Math.round(chart.sx(hoverLv)) + 0.5;
    ctx.strokeStyle = theme.axis;
    ctx.beginPath();
    ctx.moveTo(hx, p.y);
    ctx.lineTo(hx, p.y + p.h);
    ctx.stroke();
  }

  // Direct labels at the line ends, nudged apart when they would collide.
  const last = pls.maxComponents - 1;
  let yc = chart.sy(cv.rmsec[last]);
  let ycv = chart.sy(cv.rmsecv[last]);
  if (Math.abs(yc - ycv) < 14) {
    const mid = (yc + ycv) / 2;
    const up = ycv <= yc ? -7 : 7;
    ycv = mid + up;
    yc = mid - up;
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = theme.ink2;
  ctx.fillText("RMSECV", p.x + p.w + 8, ycv);
  ctx.fillText("RMSEC", p.x + p.w + 8, yc);
}

function hoverRmse(position, chart) {
  if (!position.inside) return clearHover();
  const { cv, pls } = result;
  hoverLv = Math.max(1, Math.min(pls.maxComponents, Math.round(position.x)));
  showTip(position, `${hoverLv} latent variable${hoverLv > 1 ? "s" : ""}`, [
    ["RMSECV", fixed(cv.rmsecv[hoverLv - 1], 4), chart.theme.series2],
    ["RMSEC", fixed(cv.rmsec[hoverLv - 1], 4), chart.theme.series1],
  ]);
  chart.paint();
}

// ---------------------------------------------------------------- scatter plots

function predictedPoints() {
  const lv = result.pls.numComponents;
  return {
    cal: { x: result.y, y: result.cv.outOfFold[lv - 1] },
    test: { x: result.yTest, y: result.pls.predicted[lv - 1] },
  };
}

function scorePoints() {
  const count = result.pca.numComponents;
  const pick = (scores, rows, pc) => Float64Array.from({ length: rows }, (_, i) => scores[i * count + pc - 1]);
  return {
    cal: { x: pick(result.pca.scores, result.n, state.pcX), y: pick(result.pca.scores, result.n, state.pcY) },
    test: { x: pick(result.pca.testScores, result.nTest, state.pcX), y: pick(result.pca.testScores, result.nTest, state.pcY) },
  };
}

function nearestPoint(points, sets, position, chart) {
  let best = null;
  for (const set of sets) {
    const { x, y } = points[set];
    for (let i = 0; i < x.length; i++) {
      const distance = Math.hypot(chart.sx(x[i]) - position.px, chart.sy(y[i]) - position.py);
      if (!best || distance < best.distance) best = { set, index: i, distance };
    }
  }
  return best && best.distance <= 24 ? best : null;
}

function ringHovered(ctx, chart, points, sets) {
  if (!hover || !sets.includes(hover.set)) return;
  const { x, y } = points[hover.set];
  const px = chart.sx(x[hover.index]);
  const py = chart.sy(y[hover.index]);
  const p = chart.plot;
  if (px < p.x || px > p.x + p.w || py < p.y || py > p.y + p.h) return;
  ctx.beginPath();
  ctx.arc(px, py, 8, 0, 2 * Math.PI);
  ctx.strokeStyle = chart.theme.ink;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawPredicted(ctx, chart) {
  const theme = chart.theme;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(chart.sx(chart.x[0]), chart.sy(chart.x[0]));
  ctx.lineTo(chart.sx(chart.x[1]), chart.sy(chart.x[1]));
  ctx.stroke();
  const points = predictedPoints();
  for (let i = 0; i < result.n; i++) {
    marker(ctx, "circle", chart.sx(points.cal.x[i]), chart.sy(points.cal.y[i]), 4, theme.series2, theme.surface);
  }
  for (let i = 0; i < result.nTest; i++) {
    marker(ctx, "diamond", chart.sx(points.test.x[i]), chart.sy(points.test.y[i]), 4, theme.series3, theme.surface);
  }
}

function hoverPredicted(position, chart) {
  const points = predictedPoints();
  const best = position.inside ? nearestPoint(points, ["cal", "test"], position, chart) : null;
  if (!best) return clearHover();
  const measured = points[best.set].x[best.index];
  const predicted = points[best.set].y[best.index];
  showTip(position, `${setName(best.set)} beer ${best.index + 1}`, [
    ["Measured", `${measured.toFixed(2)} % Plato`],
    [best.set === "cal" ? "Predicted in CV" : "Predicted", `${predicted.toFixed(3)} % Plato`],
    ["Residual", signed(predicted - measured)],
  ]);
  setHover({ set: best.set, index: best.index });
}

function drawScores(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const x0 = Math.round(chart.sx(0)) + 0.5;
  const y0 = Math.round(chart.sy(0)) + 0.5;
  ctx.moveTo(x0, p.y);
  ctx.lineTo(x0, p.y + p.h);
  ctx.moveTo(p.x, y0);
  ctx.lineTo(p.x + p.w, y0);
  ctx.stroke();
  const points = scorePoints();
  for (const set of visibleSets()) {
    const { x, y } = points[set];
    for (let i = 0; i < x.length; i++) {
      const colour = rampColor(extractFraction(extractOf(set, i)), theme.dark);
      marker(ctx, set === "cal" ? "circle" : "diamond", chart.sx(x[i]), chart.sy(y[i]), 4.5, colour, theme.surface);
    }
  }
}

function hoverScores(position, chart) {
  const points = scorePoints();
  const best = position.inside ? nearestPoint(points, visibleSets(), position, chart) : null;
  if (!best) return clearHover();
  const t2 = best.set === "cal" ? result.pca.calT2 : result.pca.testT2;
  const q = best.set === "cal" ? result.pca.calQ : result.pca.testQ;
  showTip(position, `${setName(best.set)} beer ${best.index + 1}`, [
    ["Original extract", `${extractOf(best.set, best.index).toFixed(2)} % Plato`],
    [`PC${state.pcX}`, points[best.set].x[best.index].toPrecision(4)],
    [`PC${state.pcY}`, points[best.set].y[best.index].toPrecision(4)],
    [`Hotelling T² (${result.pca.numComponents} PCs)`, t2[best.index].toFixed(2)],
    ["Q residual", q[best.index].toPrecision(3)],
  ]);
  setHover({ set: best.set, index: best.index });
}

// ---------------------------------------------------------------- coefficients

function drawCoef(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  const zero = Math.round(chart.sy(0)) + 0.5;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(p.x, zero);
  ctx.lineTo(p.x + p.w, zero);
  ctx.stroke();
  ctx.strokeStyle = theme.series1;
  ctx.lineWidth = result.p > 400 ? 1.25 : 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let j = 0; j < result.p; j++) {
    const x = chart.sx(result.axis[j]);
    const y = chart.sy(result.pls.coef[j]);
    if (j === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function overlayCoef(ctx, chart) {
  const column = hoverCoef ?? (hover && state.view !== "raw" ? hover.column : undefined);
  if (column === undefined || column === null || column >= result.p) return;
  const p = chart.plot;
  const x = Math.round(chart.sx(result.axis[column])) + 0.5;
  ctx.strokeStyle = chart.theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, p.y);
  ctx.lineTo(x, p.y + p.h);
  ctx.stroke();
  marker(ctx, "circle", chart.sx(result.axis[column]), chart.sy(result.pls.coef[column]), 4, chart.theme.series1, chart.theme.surface);
}

function hoverCoefficients(position, chart) {
  if (!position.inside) return clearHover();
  hoverCoef = nearestIndex(result.axis, position.x);
  showTip(position, `${result.axis[hoverCoef]} nm`, [
    ["Coefficient", result.pls.coef[hoverCoef].toPrecision(4), chart.theme.series1],
  ]);
  chart.paint();
}

// ---------------------------------------------------------------- render

function extent(arrays) {
  let min = Infinity;
  let max = -Infinity;
  for (const values of arrays) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return [min, max];
}

function renderAll() {
  if (!result) return;
  const source = spectraSource();
  const shown = visibleSets().map((set) => source[set]);
  charts.spectra.setDomain([source.axis[0], source.axis[source.cols - 1]], padded(...extent(shown), 0.04));

  const { cv, pls } = result;
  charts.rmse.setDomain([0.5, pls.maxComponents + 0.5], [0, extent([cv.rmsec, cv.rmsecv])[1] * 1.08]);

  const predicted = predictedPoints();
  const range = padded(...extent([predicted.cal.x, predicted.cal.y, predicted.test.x, predicted.test.y]), 0.05);
  charts.predicted.setDomain(range, range);

  const scores = scorePoints();
  const sets = visibleSets();
  charts.scores.setDomain(
    padded(...extent(sets.map((set) => scores[set].x)), 0.08),
    padded(...extent(sets.map((set) => scores[set].y)), 0.08),
  );

  charts.coef.setDomain([result.axis[0], result.axis[result.p - 1]], padded(...extent([pls.coef, [0]]), 0.06));
  for (const chart of Object.values(charts)) chart.render();
}

function createCharts() {
  const unit = "% Plato";
  charts.spectra = new Chart($("chart-spectra"), {
    xLabel: "Wavelength (nm)",
    yLabel: () => (state.view === "model" && state.preprocess === "snv" ? "SNV intensity" : "Absorbance"),
    brush: true,
    draw: drawSpectra,
    overlay: overlaySpectra,
    onMove: (position) => hoverSpectra(position, charts.spectra),
    onLeave: clearHover,
    onBrush: (from, to) => setWindow(from, to),
    onDoubleClick: () => setWindow(study.axis[0], study.axis[study.axis.length - 1]),
  });
  charts.rmse = new Chart($("chart-rmse"), {
    xLabel: "Latent variables",
    yLabel: `Error (${unit})`,
    integerX: true,
    margin: { left: 58, right: 66, top: 12, bottom: 42 },
    draw: drawRmse,
    overlay: overlayRmse,
    onMove: (position) => hoverRmse(position, charts.rmse),
    onLeave: clearHover,
    onClick: (position) => {
      state.lv = Math.max(1, Math.min(result.pls.maxComponents, Math.round(position.x)));
      compute();
    },
  });
  charts.predicted = new Chart($("chart-predicted"), {
    xLabel: `Measured original extract (${unit})`,
    yLabel: `Predicted (${unit})`,
    draw: drawPredicted,
    overlay: (ctx, chart) => ringHovered(ctx, chart, predictedPoints(), ["cal", "test"]),
    onMove: (position) => hoverPredicted(position, charts.predicted),
    onLeave: clearHover,
  });
  const pcLabel = (pc) => `PC${pc} (${(100 * result.pca.explainedVarianceRatio[pc - 1]).toFixed(1)} %)`;
  charts.scores = new Chart($("chart-scores"), {
    xLabel: () => pcLabel(state.pcX),
    yLabel: () => pcLabel(state.pcY),
    draw: drawScores,
    overlay: (ctx, chart) => ringHovered(ctx, chart, scorePoints(), visibleSets()),
    onMove: (position) => hoverScores(position, charts.scores),
    onLeave: clearHover,
  });
  charts.coef = new Chart($("chart-coef"), {
    xLabel: "Wavelength (nm)",
    yLabel: `Coefficient (${unit} per unit)`,
    draw: drawCoef,
    overlay: overlayCoef,
    onMove: (position) => hoverCoefficients(position, charts.coef),
    onLeave: clearHover,
  });
}

// ---------------------------------------------------------------- controls

function bindControls() {
  $("controls").addEventListener("submit", (event) => event.preventDefault());
  for (const radio of document.querySelectorAll('input[name="preprocess"]')) {
    radio.addEventListener("change", () => {
      state.preprocess = radio.value;
      compute();
    });
  }
  const windowChanged = () => {
    const from = Number($("window-from").value);
    const to = Number($("window-to").value);
    if (Number.isFinite(from) && Number.isFinite(to)) setWindow(from, to);
  };
  $("window-from").addEventListener("change", windowChanged);
  $("window-to").addEventListener("change", windowChanged);
  for (const button of document.querySelectorAll("button.preset")) {
    button.addEventListener("click", () => setWindow(Number(button.dataset.from), Number(button.dataset.to)));
  }
  $("cv-method").addEventListener("change", (event) => {
    state.cvMethod = event.target.value;
    compute();
  });
  $("cv-folds").addEventListener("change", (event) => {
    const folds = Math.round(Number(event.target.value));
    state.folds = Math.max(2, Math.min(20, Number.isFinite(folds) ? folds : 5));
    compute();
  });
  $("cv-seed").addEventListener("change", (event) => {
    const seed = Math.round(Number(event.target.value));
    state.seed = Math.max(0, Math.min(4294967295, Number.isFinite(seed) ? seed : 0));
    compute();
  });
  $("lv").addEventListener("change", (event) => {
    state.lv = event.target.value === "auto" ? "auto" : Number(event.target.value);
    compute();
  });
  for (const [id, key] of [["pc-x", "pcX"], ["pc-y", "pcY"]]) {
    $(id).addEventListener("change", (event) => {
      state[key] = Number(event.target.value);
      update();
    });
  }
  for (const radio of document.querySelectorAll('input[name="view"]')) {
    radio.addEventListener("change", () => {
      state.view = radio.value;
      update();
    });
  }
  $("show-test").addEventListener("change", (event) => {
    state.showTest = event.target.checked;
    update();
  });

  // Charts read their colours from CSS: redraw when the theme changes.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => result && update());
  new MutationObserver(() => result && update()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
}

// ---------------------------------------------------------------- start

async function start(saved) {
  try {
    const [json] = await Promise.all([
      fetch("data/beer.json").then((response) => {
        if (!response.ok) throw new Error(`data/beer.json answered HTTP ${response.status}`);
        return response.json();
      }),
      init(),
    ]);
    study = prepareStudy(json);
  } catch (error) {
    $("engine").textContent = "Not running";
    $("app").hidden = true;
    showError(
      "PATworks Online could not start.",
      ` The WebAssembly module or the beer data did not load (${error.message}). Open the page from a web server; it cannot run from a file:// address.`,
    );
    return;
  }
  extractRange = [
    Math.min(...study.cal.y, ...study.test.y),
    Math.max(...study.cal.y, ...study.test.y),
  ];
  for (const key of Object.keys(state)) {
    if (saved && typeof saved[key] === typeof state[key]) state[key] = saved[key];
    else if (saved && key === "lv" && (saved.lv === "auto" || Number.isInteger(saved.lv))) state.lv = saved.lv;
  }
  createCharts();
  bindControls();
  compute();
}

const hot = window.claude?.hot;
if (hot?.ready) hot.ready((data) => start(data ?? {}));
else start(hot?.data ?? {});

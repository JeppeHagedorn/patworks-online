// PATworks Online: the classification view: PLS-DA, and the classifiers of
// recipes (analysis.js RECIPE_MODELS), which have one model where PLS-DA has
// one per number of latent variables. app.js loads this
// module the first time a classifier is fitted (a page that never
// classifies never downloads it) and hands it the page's helpers. Every
// number shown here comes from analysis.js's PLS-DA branch, which calls the
// engine (plsdaPathSearch, PlsdaModel, the classification metrics and
// report) exactly as patworks.js does; this file draws, tabulates, writes the
// code and the exports, and checks the page against the public API.

import { greatest, least } from "./fit-core.js";
import { Chart, marker, padded, readTheme } from "./plot.js";
import { NOT_ASSIGNED, RECIPE_MODELS, capitalised, isClassifier, isRecipeModel, recipeModelWords, thresholdRanges, parseClasses, oneLine } from "./analysis.js";
import { runShownCode } from "./script-cell.js";

// The categorical slots of the page's palette, in fixed order (light, dark).
export const PALETTE = {
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};

// A second encoding of the class besides its colour: a marker shape, in fixed order.
export const SHAPES = ["circle", "square", "triangle", "diamond", "triangle-down", "hexagon"];

/** A marker of `shape` at (x, y): filled with `fill` (null: hollow, stroked with `stroke`). */
export function shapeMarker(ctx, shape, x, y, r, fill, stroke, width = 1.5) {
  ctx.beginPath();
  const poly = (points) => points.forEach(([px, py], k) => (k ? ctx.lineTo(x + px, y + py) : ctx.moveTo(x + px, y + py)));
  if (shape === "square") poly([[-r * 0.9, -r * 0.9], [r * 0.9, -r * 0.9], [r * 0.9, r * 0.9], [-r * 0.9, r * 0.9]]);
  else if (shape === "triangle") poly([[0, -r * 1.2], [r * 1.1, r * 0.8], [-r * 1.1, r * 0.8]]);
  else if (shape === "triangle-down") poly([[0, r * 1.2], [r * 1.1, -r * 0.8], [-r * 1.1, -r * 0.8]]);
  else if (shape === "diamond") poly([[0, -r * 1.25], [r * 1.25, 0], [0, r * 1.25], [-r * 1.25, 0]]);
  else if (shape === "hexagon") poly(Array.from({ length: 6 }, (_, k) => [r * 1.1 * Math.cos((Math.PI / 3) * k), r * 1.1 * Math.sin((Math.PI / 3) * k)]));
  else if (shape === "plus") {
    // Two strokes (a class only test samples have): drawn, never filled.
    ctx.moveTo(x - r * 1.3, y);
    ctx.lineTo(x + r * 1.3, y);
    ctx.moveTo(x, y - r * 1.3);
    ctx.lineTo(x, y + r * 1.3);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = stroke ?? fill;
    ctx.stroke();
    return;
  } else ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.lineWidth = width;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

/** The same marker as a small inline SVG, for legends. */
export function shapeSvg(shape, colour, hollow = false) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "-6 -6 12 12");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("class-key");
  const r = 4;
  const points = {
    square: [[-r, -r], [r, -r], [r, r], [-r, r]],
    triangle: [[0, -5], [4.5, 3.5], [-4.5, 3.5]],
    "triangle-down": [[0, 5], [4.5, -3.5], [-4.5, -3.5]],
    diamond: [[0, -5], [5, 0], [0, 5], [-5, 0]],
    hexagon: Array.from({ length: 6 }, (_, k) => [4.5 * Math.cos((Math.PI / 3) * k), 4.5 * Math.sin((Math.PI / 3) * k)]),
  }[shape];
  if (shape === "plus") {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M-5 0H5M0 -5V5");
    path.setAttribute("stroke", colour);
    path.setAttribute("stroke-width", "2");
    svg.append(path);
    return svg;
  }
  const el = points ? document.createElementNS(ns, "polygon") : document.createElementNS(ns, "circle");
  if (points) el.setAttribute("points", points.map((p) => p.join(",")).join(" "));
  else {
    el.setAttribute("r", String(r));
  }
  el.setAttribute("fill", hollow ? "none" : colour);
  el.setAttribute("stroke", colour);
  el.setAttribute("stroke-width", hollow ? "1.6" : "0");
  svg.append(el);
  return svg;
}

const three = (value) => (Number.isFinite(value) ? value.toFixed(3) : "–");
const same = (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b));

/**
 * host: the page's helpers (see classHost() in app.js). Returns the view:
 * update(), clear(), colour(), classText(), selectionDetail(), tables,
 * code(), recipe(), runCode(), predictionsCsv(), savedResults(),
 * compareSaved(), inspect().
 */
export function attachClassView(host) {
  const { $ } = host;
  const R = () => host.result();
  const active = () => isClassifier(R()?.pls?.model);
  /** A classifier of a recipe, which has no number of latent variables; its charts are those of recipe-views.js. */
  const single = () => isRecipeModel(R()?.pls?.model);
  const modelName = () => (single() ? RECIPE_MODELS[R().pls.model].name : "PLS-DA");
  /** "4 LV", "4-LV", "4 latent variables", or the model's name where there is no number. */
  const lvs = (k, text) => (single() ? modelName() : text ?? `${k} LV`);
  const C = () => R().classes;
  const lv = () => R().pls.numComponents;
  const hidden = () => host.testHidden();
  const info = () => host.info();
  const shown = () => host.displayed();

  // ------------------------------------------------------------ words

  /** A class's name, with its range for threshold classes: "low (< 10.6 % Plato)". */
  function className(name, { range = true } = {}) {
    if (name === NOT_ASSIGNED) return "not assigned";
    const cuts = C()?.cuts;
    if (!range || !cuts) return String(name);
    const entry = thresholdRanges(cuts).find((r) => r.name === name);
    if (!entry) return String(name);
    const unit = host.U() ? ` ${host.U()}` : "";
    const text = entry.low === null ? `< ${entry.high}` : entry.high === null ? `≥ ${entry.low}` : `${entry.low}–${entry.high}`;
    return `${name} (${text}${unit})`;
  }

  /** The class definition in words (also for modelText and the code). */
  function definitionText(token = shown().classes) {
    const def = parseClasses(token);
    if (!def) return "no classes";
    if (def.kind === "column") return `the class column "${info().className ?? "class"}"`;
    return `${info().responseName} cut at ${def.cuts.join(", ")}${host.U() ? ` ${host.U()}` : ""} (${thresholdRanges(def.cuts).map((r) => r.name).join(", ")})`;
  }

  // ------------------------------------------------------------ colours

  const palette = (theme) => (theme.dark ? PALETTE.dark : PALETTE.light);
  /** Colour of a class: its slot in the display order (fixed by the class definition), grey past eight. */
  function classColour(name, theme) {
    const k = C().order.findIndex((c) => same(c, name));
    return k >= 0 && k < 8 ? palette(theme)[k] : theme.ink2;
  }
  /** Shape of a class (its second encoding): by its place in the display order; a class only test samples have is a plus (never the hidden test points' diamond). */
  function classShape(name) {
    const k = C().order.findIndex((c) => same(c, name));
    return k >= 0 ? SHAPES[k % SHAPES.length] : "plus";
  }
  /** True class of a row; null for a test row while blind. */
  const truthOf = (set, index) => (set === "cal" ? C().truth[index] : hidden() ? null : C().testTruth[index]);
  /** Predicted class of a row with the count in use (null: none). */
  const predictedOf = (set, index, k = lv()) => (set === "cal" ? C().calibration[k - 1][index] : C().test[k - 1][index]);
  /** Whether a row's class is predicted right, at the count in use (null: not known, as the test set while blind). */
  const agrees = (set, index) => {
    const [truth, predicted] = [truthOf(set, index), predictedOf(set, index)];
    return truth === null || predicted === null ? null : truth === predicted;
  };

  /** Colour of a sample by its true class (grey where hidden). */
  function colour(set, index, theme) {
    const truth = truthOf(set, index);
    return truth === null ? theme.ink2 : classColour(truth, theme);
  }

  /** "low (< 10.6 % Plato)", or "hidden (blind)". */
  function classText(set, index) {
    const truth = truthOf(set, index);
    return truth === null ? "hidden (blind)" : className(truth);
  }

  /** Legend: each class (colour and shape), and, with `keys`, what filled, hollow, grey and crosses mean. */
  function legend(element, theme, keys = false) {
    const items = C().order.map((name) => {
      const span = document.createElement("span");
      span.append(shapeSvg(classShape(name), classColour(name, theme)), className(name));
      return span;
    });
    if (C().order.length > 8) {
      const more = document.createElement("span");
      more.textContent = `classes after the 8th are grey (their shapes repeat; tap a point to see its class)`;
      items.push(more);
    }
    if (keys) {
      const key = (svg, text) => {
        const span = document.createElement("span");
        span.append(svg, text);
        return span;
      };
      items.push(key(shapeSvg("circle", theme.ink), "Calibration (filled)"));
      if (host.hasTest()) items.push(key(shapeSvg("circle", theme.ink, true), hidden() ? "Test (hollow; grey diamond while blind)" : "Test (hollow)"));
      if (R().n > R().nIncluded) items.push(key(shapeSvg("circle", theme.ink2, true), "Excluded (grey, hollow)"));
      if (!hidden() && C().testTruth.some((t) => !C().order.some((c) => same(c, t)))) items.push(key(shapeSvg("plus", theme.ink2), "a class only test samples have"));
      if (element.id === "class-legend" && !single()) {
        const cross = document.createElement("span");
        cross.textContent = "× class centroid";
        items.push(cross);
      }
    }
    element.replaceChildren(...items);
  }

  /** Points of a scores plot by class: calibration filled, test hollow (grey diamonds while blind), excluded grey hollow circles. */
  function drawClassPoints(ctx, chart, points) {
    const theme = chart.theme;
    const { x, y } = points.cal;
    const r = 4.5;
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
      const px = chart.sx(x[i]);
      const py = chart.sy(y[i]);
      if (host.isExcluded("cal", i)) shapeMarker(ctx, "circle", px, py, r, theme.surface, theme.ink2, 1.5);
      else {
        const truth = truthOf("cal", i);
        shapeMarker(ctx, classShape(truth), px, py, r, classColour(truth, theme), theme.surface, 1);
      }
    }
    if (!host.state().showTest) return;
    for (let i = 0; i < points.test.x.length; i++) {
      const truth = truthOf("test", i);
      const px = chart.sx(points.test.x[i]);
      const py = chart.sy(points.test.y[i]);
      if (truth === null) shapeMarker(ctx, "diamond", px, py, r, theme.surface, theme.ink2, 2);
      else shapeMarker(ctx, classShape(truth), px, py, r, theme.surface, classColour(truth, theme), 2);
    }
  }

  // ------------------------------------------------------------ charts

  const cvChart = new Chart($("chart-class-cv"), {
    xLabel: () => (active() && !single() ? "Latent variables" : ""),
    yLabel: () => (active() && !single() ? "Cross-validated score" : ""),
    integerX: true,
    margin: { left: 58, right: 112, top: 12, bottom: 42 },
    draw: (ctx, chart) => active() && !single() && drawCurve(ctx, chart),
    overlay: (ctx, chart) => active() && !single() && overlayCurve(ctx, chart),
    onMove: (position) => active() && !single() && hoverCurve(position, cvChart),
    onLeave: () => host.clearHover(),
    onClick: (position) => {
      if (!active() || single()) return;
      host.setLv(Math.max(1, Math.min(R().pls.maxComponents, Math.round(position.x))));
    },
  });
  let hoverLv = null;
  const curves = () => [
    ["Balanced accuracy", R().cv.balancedAccuracy, "series2"],
    ["Accuracy", R().cv.accuracy, "series1"],
  ];
  function drawCurve(ctx, chart) {
    const max = R().pls.maxComponents;
    for (const [, values, key] of curves()) {
      ctx.strokeStyle = chart.theme[key];
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let a = 0; a < max; a++) (a ? ctx.lineTo : ctx.moveTo).call(ctx, chart.sx(a + 1), chart.sy(values[a]));
      ctx.stroke();
      for (let a = 0; a < max; a++) marker(ctx, "circle", chart.sx(a + 1), chart.sy(values[a]), 4, chart.theme[key], chart.theme.surface);
    }
  }
  function overlayCurve(ctx, chart) {
    const theme = chart.theme;
    const p = chart.plot;
    const k = lv();
    const x = Math.round(chart.sx(k)) + 0.5;
    ctx.strokeStyle = theme.ink2;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, p.y);
    ctx.lineTo(x, p.y + p.h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(chart.sx(k), chart.sy(R().cv.balancedAccuracy[k - 1]), 7.5, 0, 2 * Math.PI);
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = `12px ${theme.font}`;
    ctx.fillStyle = theme.ink;
    ctx.textBaseline = "top";
    const nearRight = chart.sx(k) > p.x + p.w - 70;
    ctx.textAlign = nearRight ? "right" : "left";
    ctx.fillText(`${k} in use`, chart.sx(k) + (nearRight ? -6 : 6), p.y + 2);
    if (hoverLv && hoverLv !== k) {
      const hx = Math.round(chart.sx(hoverLv)) + 0.5;
      ctx.strokeStyle = theme.axis;
      ctx.beginPath();
      ctx.moveTo(hx, p.y);
      ctx.lineTo(hx, p.y + p.h);
      ctx.stroke();
    }
    // Direct labels at the line ends, nudged apart when they would collide.
    const last = R().pls.maxComponents - 1;
    let yb = chart.sy(R().cv.balancedAccuracy[last]);
    let ya = chart.sy(R().cv.accuracy[last]);
    if (Math.abs(yb - ya) < 14) {
      const mid = (yb + ya) / 2;
      const up = yb <= ya ? -7 : 7;
      yb = mid + up;
      ya = mid - up;
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = theme.ink2;
    ctx.fillText("Balanced acc.", p.x + p.w + 8, yb);
    ctx.fillText("Accuracy", p.x + p.w + 8, ya);
  }
  function hoverCurve(position, chart) {
    if (!position.inside) return host.clearHover();
    hoverLv = Math.max(1, Math.min(R().pls.maxComponents, Math.round(position.x)));
    host.showTip(position, `${hoverLv} latent variable${hoverLv === 1 ? "" : "s"}`, [
      ["Balanced accuracy CV", three(R().cv.balancedAccuracy[hoverLv - 1]), chart.theme.series2],
      ["Accuracy CV", three(R().cv.accuracy[hoverLv - 1]), chart.theme.series1],
      ["MCC CV", three(R().cv.mcc[hoverLv - 1])],
    ]);
    chart.paint();
  }

  /** Scores of the model on its first two latent variables (the second is zero with one). */
  function scorePoints() {
    if (single()) return host.recipeViews().classPoints();
    const { scores } = C();
    const w = scores.columns;
    const pick = (flat, rows, a) => Float64Array.from({ length: rows }, (_, i) => (a < w ? flat[i * w + a] : 0));
    return {
      cal: { x: pick(scores.cal, R().n, 0), y: pick(scores.cal, R().n, 1) },
      test: { x: pick(scores.test, R().nTest, 0), y: pick(scores.test, R().nTest, 1) },
    };
  }
  const scoresChart = new Chart($("chart-class-scores"), {
    xLabel: () => (!active() ? "" : single() ? host.recipeViews().classLabels().x : "PLS-DA score, LV1"),
    yLabel: () => (!active() ? "" : single() ? host.recipeViews().classLabels().y : C().scores.columns > 1 ? "PLS-DA score, LV2" : "(one latent variable)"),
    draw: (ctx, chart) => active() && drawScores(ctx, chart),
    overlay: (ctx, chart) => {
      if (!active()) return;
      if (single()) host.recipeViews().nameClasses(ctx, chart, (name) => className(name, { range: false }));
      host.ringMarked(ctx, chart, scorePoints(), host.visibleSets());
    },
    onMove: (position) => active() && hoverScores(position, scoresChart),
    onLeave: () => host.clearHover(),
    onClick: (position) => active() && host.selectNearest(scorePoints(), host.visibleSets(), position, scoresChart),
  });
  function drawScores(ctx, chart) {
    if (single()) return host.recipeViews().drawClasses(ctx, chart, { points: scorePoints(), draw: drawClassPoints });
    const theme = chart.theme;
    const p = chart.plot;
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(chart.sx(0)) + 0.5, p.y);
    ctx.lineTo(Math.round(chart.sx(0)) + 0.5, p.y + p.h);
    ctx.moveTo(p.x, Math.round(chart.sy(0)) + 0.5);
    ctx.lineTo(p.x + p.w, Math.round(chart.sy(0)) + 0.5);
    ctx.stroke();
    drawClassPoints(ctx, chart, scorePoints());
    // Class centroids (the mean calibration score of each class): a cross in the class's colour.
    const { centroids, model, scores } = C();
    const w = scores.columns;
    model.forEach((name, k) => {
      const cx = chart.sx(centroids[k * w]);
      const cy = chart.sy(w > 1 ? centroids[k * w + 1] : 0);
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(cx - 7, cy - 7);
      ctx.lineTo(cx + 7, cy + 7);
      ctx.moveTo(cx + 7, cy - 7);
      ctx.lineTo(cx - 7, cy + 7);
      ctx.stroke();
      ctx.strokeStyle = classColour(name, theme);
      ctx.lineWidth = 2.5;
      ctx.stroke();
    });
  }
  function hoverScores(position, chart) {
    const points = scorePoints();
    const best = position.inside ? host.nearestPoint(points, host.visibleSets(), position, chart) : null;
    if (!best) return host.clearHover();
    const predicted = predictedOf(best.set, best.index);
    const how = best.set === "test" ? "Predicted" : host.isExcluded("cal", best.index) ? "Predicted as a new sample" : "Predicted in cross-validation";
    host.showTip(position, host.beerName(best.set, best.index), [
      ["True class", classText(best.set, best.index), truthOf(best.set, best.index) === null ? undefined : colour(best.set, best.index, chart.theme)],
      ...(single() ? [host.recipeViews().classRow(best)] : []),
      [`${how} (${lvs(lv())})`, predicted === null ? "none" : className(predicted)],
      ...(single() ? [] : [["LV1", points[best.set].x[best.index].toPrecision(4)]]),
      ...(!single() && C().scores.columns > 1 ? [["LV2", points[best.set].y[best.index].toPrecision(4)]] : []),
      ...host.excludedRows(best),
    ]);
    host.setHover({ set: best.set, index: best.index });
  }
  host.register("classCv", cvChart);
  host.register("classScores", scoresChart);

  // ------------------------------------------------------------ tables

  /** A confusion matrix (true classes in rows) as a table. */
  function confusionTable(table, score, caption) {
    table.replaceChildren();
    if (!score) return;
    const cap = table.createCaption();
    cap.className = "visually-hidden";
    cap.textContent = caption;
    const head = table.createTHead().insertRow();
    const corner = document.createElement("th");
    corner.textContent = "True \\ predicted";
    corner.scope = "col";
    head.append(corner);
    for (const name of score.classes) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = className(name, { range: !single() }); // (short where a column "not assigned" follows)
      head.append(th);
    }
    const body = table.createTBody();
    score.confusion.forEach((row, i) => {
      if (score.classes[i] === NOT_ASSIGNED) return; // (a column only: no sample is truly of it)
      const tr = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = className(score.classes[i], { range: !single() });
      tr.append(th);
      row.forEach((count, j) => {
        const td = tr.insertCell();
        td.textContent = String(count);
        if (i === j) td.className = "hit";
        else if (count > 0) td.className = "miss";
      });
    });
  }

  /** The classification report (per class, then overall) as a table. */
  function reportTable(table, report, caption = "") {
    table.replaceChildren();
    if (!report) return;
    const cap = table.createCaption();
    cap.className = "visually-hidden";
    cap.textContent = caption;
    const header = ["Class", "Support", "Sensitivity", "Specificity", "Precision", "F1", "MCC"];
    const head = table.createTHead().insertRow();
    for (const text of header) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of report.perClass) {
      if (row.class === NOT_ASSIGNED) continue;
      const cells = [String(row.support), three(row.sensitivity ?? NaN), three(row.specificity ?? NaN), three(row.precision ?? NaN), three(row.f1 ?? NaN), three(row.mcc ?? NaN)];
      const tr = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = String(row.class);
      tr.append(th);
      for (const text of cells) tr.insertCell().textContent = text;
    }
    // The overall figures under the table (they are not per-class columns).
    const foot = table.createTFoot().insertRow();
    foot.className = "overall";
    const cell = foot.insertCell();
    cell.colSpan = header.length;
    cell.textContent = `Overall, ${report.numSamples} ${info().nouns}: accuracy ${three(report.accuracy ?? NaN)}, balanced accuracy ${three(report.balancedAccuracy ?? NaN)}, macro F1 ${three(report.macroF1 ?? NaN)}, MCC ${three(report.mcc ?? NaN)}.`;
  }

  /** Table: classification by number of latent variables, and the test predictions. */
  function updateTables() {
    const { cv, pls } = R();
    const k = lv();
    let cumulative = 0;
    if (single()) host.fillTable($("table-lv"), ["Model", "Balanced accuracy CV", "Accuracy CV", "MCC CV"], [[capitalised(modelName()), three(cv.balancedAccuracy[0]), three(cv.accuracy[0]), three(cv.mcc[0])]]);
    else host.fillTable(
      $("table-lv"),
      ["Latent variables", "Balanced accuracy CV", "Accuracy CV", "MCC CV", "X variance, cumulative %"],
      Array.from({ length: pls.maxComponents }, (_, a) => {
        cumulative += pls.explainedX[a] ?? NaN;
        return [String(a + 1), three(cv.balancedAccuracy[a]), three(cv.accuracy[a]), three(cv.mcc[a]), Number.isFinite(cumulative) ? (100 * cumulative).toFixed(2) : "–"];
      }),
      k - 1,
    );
    $("table-lv-title").textContent = single() ? "Table: classification" : "Table: classification by number of latent variables";
    const idButton = (i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "row-id";
      button.textContent = host.idOf("test", i);
      button.addEventListener("click", () => host.select({ set: "test", index: i }));
      return button;
    };
    host.fillTable(
      $("table-test"),
      [`Test ${info().noun}`, "True class", `Predicted class (${lvs(k)})`, "Correct"],
      Array.from({ length: R().nTest }, (_, i) => {
        const truth = truthOf("test", i);
        const predicted = predictedOf("test", i);
        return [idButton(i), truth === null ? "hidden" : className(truth), className(predicted), truth === null ? "hidden" : truth === predicted ? "yes" : "no"];
      }),
    );
    $("csv-hint").textContent = `All ${R().n + R().nTest} ${info().nouns}: id, role, source row, fold, the reference value, how each was predicted, whether excluded and why, then the true class, the predicted class and whether they agree (as Export: Predictions; the regression columns stay empty for ${single() ? "a classifier" : "PLS-DA"}).`;
  }

  // ------------------------------------------------------------ update

  function update() {
    const r = R();
    const k = lv();
    const req = shown();
    const theme = readTheme(document.documentElement);
    const nIn = r.nIncluded;
    const test = host.hasTest();
    const blind = hidden();
    const excluded = r.n - r.nIncluded;
    const design = host.designTile(req);
    $("ctile-lv-label").textContent = single() ? "Model" : "Latent variables";
    $("ctile-lv").textContent = single() ? (RECIPE_MODELS[r.pls.model].short ?? modelName()) : String(k);
    $("ctile-lv-note").textContent =
      single() ? host.recipeTileNote(req) : req.lv === "auto"
        ? `PLS-DA; highest CV balanced accuracy of 1–${r.pls.maxComponents} (fewest on ties)`
        : `PLS-DA, ${req.kept ? "kept from the log" : host.ofRecipe(req, k) ? "from the recipe" : "set by you"}; the best CV balanced accuracy is at ${r.cv.best}`;
    $("ctile-cv-ba").textContent = three(r.cv.balancedAccuracy[k - 1]);
    $("ctile-cv-ba-note").textContent = `${design}, ${nIn} calibration ${info().nouns}${excluded ? `, ${excluded} excluded` : ""}`;
    $("ctile-cv-acc").textContent = three(r.cv.accuracy[k - 1]);
    $("ctile-cv-acc-note").textContent = `MCC ${three(r.cv.mcc[k - 1])}`;
    $("ctile-test-ba").textContent = !test ? "–" : blind ? "hidden" : three(C().testCurve.balancedAccuracy[k - 1]);
    $("ctile-test-ba-note").textContent = !test ? "no test set" : blind ? "blind: lock the model to see" : [`${r.nTest} test ${info().nouns}`, host.testBatchNote(req)].filter(Boolean).join("; ");
    $("ctile-test-acc").textContent = !test ? "–" : blind ? "hidden" : three(C().testCurve.accuracy[k - 1]);
    $("ctile-test-acc-note").textContent = !test || blind ? "" : `MCC ${three(C().testCurve.mcc[k - 1])}`;

    $("class-cv-hint").textContent =
      `Each calibration ${info().noun} is classified by a model that did not see it (balanced accuracy: the mean of the classes' recalls; accuracy: the share right). ` +
      `The library's rule chooses ${r.cv.best} (the highest balanced accuracy, the fewest latent variables on ties). Click a point to use that many latent variables.`;
    const stable = r.pls.maxStableComponents < r.pls.maxComponents ? ` Only ${r.pls.maxStableComponents} of ${r.pls.maxComponents} components are numerically stable.` : "";
    const scoresHint = (k, stable, excluded) =>
      `Scores of the PLS-DA model fitted on the ${nIn} calibration ${info().nouns} (test${excluded ? " and excluded" : ""} ${info().nouns} projected), coloured by true class${test && blind ? " (test hidden: grey)" : ""}; crosses are the class centroids. ` +
      `A ${info().noun} is assigned to the nearest centroid over the first ${k} score${k === 1 ? "" : "s"}.${stable}`;
    $("class-scores-hint").textContent = single() ? host.recipeViews().classHint() : scoresHint(k, stable, excluded);
    // Room for any number of components, so that the next result moves nothing.
    if (!single()) host.keepRoom($("class-scores-hint").parentElement, scoresHint(10, " Only 10 of 10 components are numerically stable.", true));
    confusionTable($("class-confusion-cv"), C().cvScore, `Cross-validation confusion matrix with ${lvs(k, `${k} latent variables`)}`);
    reportTable($("class-report-cv"), C().cvScore.report, `Classification report, cross-validation, ${lvs(k, `${k} latent variables`)}`);
    $("class-cv-matrix-hint").textContent = `Calibration ${info().nouns} of the model, out of fold, ${lvs(k)}: true class in rows, predicted in columns (excluded ${info().nouns} are not counted).`;
    const testHint = $("class-test-matrix-hint");
    if (!test) {
      testHint.textContent = "This study has no test set.";
      confusionTable($("class-confusion-test"), null);
      reportTable($("class-report-test"), null);
    } else if (blind) {
      testHint.textContent = `Blind: the test ${info().nouns}' classes, the confusion matrix and the report are hidden until you lock the model. Their predicted classes are in Table: test set predictions.`;
      confusionTable($("class-confusion-test"), null);
      reportTable($("class-report-test"), null);
    } else {
      testHint.textContent = `${r.nTest} test ${info().nouns}, ${lvs(k)}: true class in rows, predicted in columns.`;
      confusionTable($("class-confusion-test"), C().testScore, `Test confusion matrix with ${lvs(k, `${k} latent variables`)}`);
      reportTable($("class-report-test"), C().testScore.report, `Classification report, test set, ${lvs(k, `${k} latent variables`)}`);
    }
    legend($("class-legend"), theme, true);
    legend($("class-legend-spectra"), theme);
    updateTables();
    // Domains: the curve from 0 to 1, the scores from the points and centroids shown.
    scoresChart.options.integerX = single(); // (by class: x has no values)
    if (single()) {
      const [x, y] = host.recipeViews().classDomain();
      return scoresChart.setDomain(x, y);
    }
    cvChart.setDomain([0.5, r.pls.maxComponents + 0.5], [0, 1.05]);
    const points = scorePoints();
    const sets = host.visibleSets();
    const w = C().scores.columns;
    const cx = Array.from({ length: C().model.length }, (_, k2) => C().centroids[k2 * w]);
    const cy = Array.from({ length: C().model.length }, (_, k2) => (w > 1 ? C().centroids[k2 * w + 1] : 0));
    const finite = (values) => values.filter(Number.isFinite);
    const span = (list) => padded(least(list), greatest(list), 0.08);
    scoresChart.setDomain(span(finite([...sets.flatMap((s) => Array.from(points[s].x)), ...cx])), span(finite([...sets.flatMap((s) => Array.from(points[s].y)), ...cy])));
  }

  function clear() {
    for (const id of ["ctile-lv", "ctile-cv-ba", "ctile-cv-acc", "ctile-test-ba", "ctile-test-acc"]) $(id).textContent = "–";
    for (const id of ["class-confusion-cv", "class-report-cv", "class-confusion-test", "class-report-test"]) $(id).replaceChildren();
  }

  // ------------------------------------------------------------ selection

  function selectionDetail(item) {
    const k = lv();
    const ref = (set, index) => {
      const value = set === "cal" ? R().y[index] : hidden() ? NaN : R().yTest[index];
      return Number.isFinite(value) ? `, ${info().responseName} ${host.withUnit(value.toFixed(2))}` : "";
    };
    const verdict = (truth, predicted) => (predicted === null ? "" : truth === predicted ? " (right)" : " (wrong)");
    if (item.set === "test") {
      const predicted = predictedOf("test", item.index);
      if (hidden()) return ` (test source row ${item.index + 1}): predicted class ${className(predicted)} with ${lvs(k)}; true class hidden (blind).`;
      const truth = truthOf("test", item.index);
      return ` (test source row ${item.index + 1}): true class ${className(truth)}${ref("test", item.index)}; predicted ${className(predicted)} with ${lvs(k)}${verdict(truth, predicted)}.`;
    }
    const truth = truthOf("cal", item.index);
    const predicted = predictedOf("cal", item.index);
    if (host.isExcluded("cal", item.index)) {
      const entry = host.exclusionOf(host.idOf("cal", item.index));
      return (
        ` (calibration source row ${item.index + 1}, excluded from calibration${entry?.reason ? `: “${entry.reason}”` : ""}): true class ${className(truth)}${ref("cal", item.index)}; ` +
        (predicted === null
          ? `no prediction: ${R().excludedNotes.find((note) => note.id === host.idOf("cal", item.index))?.message ?? "its spectrum cannot be preprocessed"}.`
          : `predicted ${className(predicted)} as a new sample by the ${lvs(k, `${k}-LV`)} model of the other ${R().nIncluded}${verdict(truth, predicted)}.`)
      );
    }
    return (
      ` (calibration source row ${item.index + 1}, cross-validation fold ${R().cv.foldIds[item.index] + 1}): true class ${className(truth)}${ref("cal", item.index)}; ` +
      `predicted ${className(predicted)} by the ${lvs(k, `${k}-LV`)} model fitted without it${verdict(truth, predicted)}.`
    );
  }

  // ------------------------------------------------------------ code, recipe, Run it here

  /** The dataset with the classes of the definition (the threshold classes added; a class column is read with the data). */
  function classed(dataset, token = shown().classes) {
    const def = parseClasses(token);
    if (def?.kind !== "cut") return dataset;
    const names = thresholdRanges(def.cuts).map((r) => r.name);
    return host.pw.datasets.withClasses(dataset, (row) => names[def.cuts.filter((cut) => row.reference >= cut).length], { name: `${info().responseName} class` });
  }

  /** The code that reads the study into `data` (`source`, of dataCode in app.js), with the classes on screen. */
  function classSource(source) {
    const { classes } = shown();
    const def = parseClasses(classes);
    if (def?.kind !== "cut") return [...source, `// Classes: ${oneLine(definitionText(classes))} (read with the data: data.classes).`];
    return [
      ...source.slice(0, -1),
      // (A set of instrument files already has its "spectra": this name is free in every case.)
      source[source.length - 1].replace(/^const data = /, "const unlabelled = "),
      // Text from files (names, units) stays on its comment's line: oneLine.
      `// Classes: ${oneLine(definitionText(classes))}; a value equal to a cut point goes to the class above it.`,
      `const cuts = ${JSON.stringify(def.cuts)};`,
      `const names = ${JSON.stringify(thresholdRanges(def.cuts).map((r) => r.name))};`,
      `const data = pw.datasets.withClasses(unlabelled, (row) => names[cuts.filter((cut) => row.reference >= cut).length], { name: ${JSON.stringify(`${info().responseName} class`)} });`,
    ];
  }

  function code({ relative = false } = {}) {
    const req = shown();
    const k = lv();
    const max = R().pls.maxComponents;
    const base = relative ? "./patworks.js" : new URL("patworks.js", location.href).href;
    const { ids: excludedIds, ranges } = host.shownCuration();
    const chain = host.chainOf(req);
    const pre = chain.steps(ranges).map((s) => s.code);
    const model = (count) => chain.model(count).code;
    const { needs, source, calibration, design } = host.dataCode(req, excludedIds);
    const test = host.hasTest();
    const curated = excludedIds.length > 0;
    return [
      `// ${oneLine(`PATworks: ${chain.raw && !chain.recipe ? "" : `${chain.text}, `}${modelName()}, ${host.axisRange(req.from, req.to)}${ranges ? ` without ${host.rangesText(req.excludedRanges ?? [], req.from, req.to)}` : ""}, ${host.cvLabel(req)} cross-validation.`)}`,
      ...needs,
      `const pw = await import(${JSON.stringify(base)});`,
      `await pw.load();`,
      ...classSource(source),
      ...calibration,
      ...(test ? [`const test = data.role("test");`] : []),
      ``,
      ...(single() ? [
        `// ${capitalised(recipeModelWords(req.recipe.model))}, as in the recipe.`,
        ...design,
        `const template = pw.pipeline(${[...pre, model(1)].join(", ")});`,
        `const cv = await pw.crossValidate(template, cal, ${host.cvCode(req)});`,
      ] : [
      `// Cross-validated over 1-${max} latent variables; bestComponents is the library's choice (highest balanced accuracy, fewest on ties): ${R().cv.best}.`,
      ...design,
      `const cv = await pw.crossValidate(pw.pipeline(${[...pre, model(max)].join(", ")}), cal, ${host.cvCode(req)});`,
      req.lv === "auto" ? `const k = ${k}; // cv.bestComponents, now fixed` : `const k = ${k}; // ${host.ofRecipe(req, k) ? "as in the recipe" : `chosen ${req.kept ? "as in the log" : "by hand"}`}`,
      `const template = pw.pipeline(${[...pre, model("k")].join(", ")});`,
      ]),
      ...(test || curated
        ? [
            `const fitted = await template.fit(cal);`,
            ...(test ? [`const evaluation = await pw.evaluate(test, await fitted.predict(test));`] : []),
            ...(curated
              ? [
                  `// Excluded rows as new samples, one at a time (a spectrum the preprocessing cannot take gets none).`,
                  `const excludedPredictions = [];`,
                  `for (const { id } of excluded) {`,
                  `  try {`,
                  `    excludedPredictions.push({ id, predicted: (await fitted.predict(calibration.select([id]))).labels[0] });`,
                  `  } catch (error) {`,
                  `    excludedPredictions.push({ id, predicted: null, error: \`\${error.code}: \${error.message}\` });`,
                  `  }`,
                  `}`,
                ]
              : []),
            `fitted.dispose();`,
          ]
        : []),
      ``,
      `console.log({ ${single() ? "balancedAccuracyCv: cv.metrics.balancedAccuracy, accuracyCv: cv.metrics.accuracy" : "k, bestComponents: cv.bestComponents, balancedAccuracyCv: cv.curve.balancedAccuracy[k - 1], accuracyCv: cv.curve.accuracy[k - 1]"}${test ? ", accuracyTest: evaluation.accuracy, balancedAccuracyTest: evaluation.balancedAccuracy, mccTest: evaluation.mcc" : ""} });`,
      ...(test ? [`console.table(evaluation.rows);`] : []),
      ...(curated ? [`console.table(excludedPredictions);`] : []),
      `({ ${["cv", ...(test ? ["evaluation"] : []), ...(curated ? ["excludedPredictions"] : [])].join(", ")} });`,
    ].join("\n");
  }

  /** Recipe of the model on screen: the dataset with its classes, the plsda() template. */
  function recipe() {
    const req = shown();
    const windowed = host.curatedDataset(classed(host.studyDataset().window(req.from, req.to)));
    const out = host.pw.recipe({
      study: windowed,
      window: [req.from, req.to],
      template: host.templateFor(lv()),
      validation: { ...host.cvOptions(), selection: single() ? "as in the recipe it was made with" : req.lv === "auto" ? `highest balanced accuracy, 1-${R().pls.maxComponents} LV (fewest on ties)` : req.kept ? "kept from the blind-mode log" : host.ofRecipe(req, lv()) ? "as in the recipe it was made with" : "fixed by hand" },
    });
    const def = parseClasses(req.classes);
    out.classDefinition = def?.kind === "cut"
      ? { token: req.classes, from: info().responseName, unit: host.U() || null, cuts: def.cuts.slice(), classes: thresholdRanges(def.cuts), rule: "a value equal to a cut point goes to the class above it" }
      : { token: req.classes, column: info().className ?? null };
    return out;
  }

  /**
   * Run the code shown in the code panel, as it is shown, in a worker of its
   * own (runShownCode, script-cell.js): never on the page. Resolves to
   * { cv, evaluation, excludedPredictions } as that code computes them.
   */
  function runShown() {
    return runShownCode(host.shownCode(), host.files());
  }

  async function runCode(status) {
    const k = lv();
    const shownResult = R();
    const max = shownResult.pls.maxComponents;
    const split = host.info().split ?? null;
    const startTime = performance.now();
    let ran;
    try {
      ran = await runShown();
    } catch (error) {
      // The code shown checks that selectSamples gives the page's split, and throws if not (as for regression).
      if (!split || !/selectSamples gives another split than the one chosen in the page/.test(error.message)) throw error;
      if (shownResult !== R()) return;
      status.className = "code-status fail";
      status.textContent = `Different results: another split from selectSamples than the one chosen in the page (${split.testIds.length} test). ${(performance.now() - startTime).toFixed(1)} ms.`;
      return;
    }
    const { cv, evaluation = null, excludedPredictions = null } = ran;
    // (Of a classifier of a recipe: one cross-validation. The code says null where the page says "not assigned".)
    const one = single();
    const named = (labels) => (one ? labels.map((label) => label ?? NOT_ASSIGNED) : labels);
    const excludedLabels = excludedPredictions ? excludedPredictions.map((entry) => (one && !entry.error ? entry.predicted ?? NOT_ASSIGNED : entry.predicted)) : null;
    const elapsed = performance.now() - startTime;
    if (shownResult !== R()) return; // the settings changed meanwhile
    const C2 = shownResult.classes;
    const included = (labels) => labels.filter((_, i) => !shownResult.excluded[i]);
    let differ = 0;
    let compared = 0;
    // Every position of either list; one the other lacks counts as different.
    const compareLabels = (a, b) => {
      compared += a.length;
      for (let i = 0; i < Math.max(a.length, b.length); i++) differ += i < a.length && i < b.length && same(a[i], b[i]) ? 0 : 1;
    };
    // What the page has and the code does not give counts as different too.
    const missing = [];
    const curves = one ? [named(cv.predictions?.labels ?? [])] : Array.isArray(cv.outOfFold) ? cv.outOfFold : [];
    if (curves.length !== max) missing.push(`cross-validation with ${curves.length} counts, the page ${max}`);
    for (let a = 0; a < max; a++) compareLabels(curves[a] ?? [], included(C2.calibration[a]));
    let worst = 0;
    const gap = (x, y) => (x === y || (Number.isNaN(x) && Number.isNaN(y)) ? 0 : Math.abs(x - y) || Infinity);
    for (const [name, page] of [["accuracy", shownResult.cv.accuracy], ["balancedAccuracy", shownResult.cv.balancedAccuracy], ["mcc", shownResult.cv.mcc]]) {
      for (let a = 0; a < max; a++) worst = Math.max(worst, gap(page[a], one ? cv.metrics?.[name] : cv.curve?.[name]?.[a]));
    }
    const bestSame = one || cv.bestComponents === shownResult.cv.best;
    if (excludedLabels) compareLabels(excludedLabels, C2.calibration[k - 1].filter((_, i) => shownResult.excluded[i]));
    else if (shownResult.excluded.some(Boolean)) missing.push("no predictions of the excluded rows");
    if (evaluation) {
      compareLabels(named(evaluation.rows.map((row) => row.predicted)), C2.test[k - 1]);
      for (const name of ["accuracy", "balancedAccuracy", "mcc"]) worst = Math.max(worst, gap(C2.testCurve[name][k - 1], evaluation[name]));
      if (JSON.stringify(evaluation.confusion) !== JSON.stringify(reorder(evaluation, C2.testScore))) differ++;
    } else if (host.hasTest()) missing.push("no test predictions");
    // A split: its test rows are the page's, and the code's.
    const pageTest = Array.from({ length: C2.test[k - 1]?.length ?? 0 }, (_, i) => host.idOf("test", i));
    const splitSame = !split || (JSON.stringify(pageTest) === JSON.stringify(split.testIds) && (!evaluation || JSON.stringify(evaluation.rows.map((row) => row.id)) === JSON.stringify(split.testIds)));
    const ok = differ === 0 && worst <= 1e-12 && bestSame && splitSame && !missing.length;
    status.className = `code-status ${ok ? "ok" : "fail"}`;
    status.textContent =
      `${ok ? "Same results" : "Different results"}: ${split ? `${splitSame ? "the same" : "another"} split from selectSamples (${split.testIds.length} test), ` : ""}` +
      `${compared} class predictions (cross-validation${one ? "" : ` with 1–${max} LV`}` +
      `${excludedLabels ? `, ${excludedLabels.length} excluded` : ""}${evaluation ? `, ${evaluation.n} test` : ""}), ${differ} different${missing.length ? ` (the code gives ${missing.join("; ")})` : ""}; ` +
      `largest difference in the accuracy, balanced accuracy and MCC ${worst.toExponential(1)}${one ? "" : `; the library chooses ${cv.bestComponents} LV${bestSame ? ", as the page" : `, the page ${shownResult.cv.best}`}`}. ` +
      `Balanced accuracy CV ${three(one ? cv.metrics?.balancedAccuracy : cv.curve?.balancedAccuracy?.[k - 1])} with ${lvs(k)}` +
      `${!evaluation ? "" : hidden() ? " (test results hidden: blind)" : `, test ${three(evaluation.balancedAccuracy)}`}. ${elapsed.toFixed(1)} ms.`;
  }

  /** The page's test confusion matrix in the order of pw.evaluate's (its classes sorted). */
  function reorder(evaluation, score) {
    return evaluation.classes.map((t) => evaluation.classes.map((p) => {
      const i = score.classes.findIndex((c) => same(c, t));
      const j = score.classes.findIndex((c) => same(c, p));
      return i < 0 || j < 0 ? 0 : score.confusion[i][j];
    }));
  }

  // ------------------------------------------------------------ exports and saved analyses

  /** Export: Predictions for PLS-DA: the regression columns (empty where they mean nothing), then the classes. */
  function predictionsCsv() {
    const { cell, num, text, withBatches } = host.csv;
    const k = lv();
    const blind = hidden();
    const tag = host.unitTag();
    const header = [
      "id", "role", "source_row", "fold", `measured${tag}`, `predicted${tag}`, "prediction", `residual${tag}`, "share_of_test_sse",
      "excluded", "exclusion_reason", "t2", "t2_limit", "t2_beyond", "q", "q_limit", "q_beyond",
      "true_class", "predicted_class", "correct",
    ];
    const empty6 = ["", "", "", "", "", ""];
    const classCells = (truth, predicted) => [truth === null ? "" : cell(String(truth)), predicted === null ? "" : cell(predicted === NOT_ASSIGNED ? "not assigned" : String(predicted)), truth === null || predicted === null ? "" : truth === predicted ? "1" : "0"];
    const rows = host.allRows().map(([set, i]) => {
      const predicted = predictedOf(set, i, k);
      const truth = truthOf(set, i);
      if (set === "test") return [cell(host.idOf("test", i)), "test", i + 1, "", blind ? "" : num(R().yTest[i]), "", "external", "", "", "0", "", ...empty6, ...classCells(truth, predicted)];
      if (host.isExcluded("cal", i)) {
        const reason = host.exclusionOf(host.idOf("cal", i))?.reason ?? "";
        return [cell(host.idOf("cal", i)), "calibration", i + 1, "", num(R().y[i]), "", predicted === null ? "not predicted" : "new sample", "", "", "1", cell(reason), ...empty6, ...classCells(truth, predicted)];
      }
      return [cell(host.idOf("cal", i)), "calibration", i + 1, R().cv.foldIds[i] + 1, num(R().y[i]), "", "cross-validation", "", "", "0", "", ...empty6, ...classCells(truth, predicted)];
    });
    return text(...withBatches(header, rows));
  }

  /** The results a saved analysis keeps (while blind, without the test metrics). */
  function savedResults() {
    const k = lv();
    const r = R();
    const { ids } = host.shownCuration();
    const included = (values) => values.filter((_, i) => !r.excluded[i]);
    return {
      balancedAccuracyCv: r.cv.balancedAccuracy[k - 1],
      accuracyCv: r.cv.accuracy[k - 1],
      foldIds: included(Array.from(r.cv.foldIds)),
      outOfFoldClasses: included(C().calibration[k - 1]),
      ...(ids.length ? { excludedIds: ids, excludedClasses: C().calibration[k - 1].filter((_, i) => r.excluded[i]) } : {}),
      testClasses: C().test[k - 1].slice(),
      ...(hidden() ? {} : { testAccuracy: C().testCurve.accuracy[k - 1], testBalancedAccuracy: C().testCurve.balancedAccuracy[k - 1], testMcc: C().testCurve.mcc[k - 1] }),
    };
  }

  /** Compare a saved analysis's class predictions with the model now on screen: { compared, differ, shape }. */
  function compareSaved(saved) {
    const k = lv();
    const r = R();
    let compared = 0;
    let differ = 0;
    let shape = false;
    const check = (list, now) => {
      if (list === undefined) return;
      if (!Array.isArray(list) || list.length !== now.length) {
        shape = true;
        return;
      }
      compared += now.length;
      list.forEach((v, i) => (differ += same(v, now[i]) ? 0 : 1));
    };
    check(saved.outOfFoldClasses, C().calibration[k - 1].filter((_, i) => !r.excluded[i]));
    check(saved.excludedClasses, C().calibration[k - 1].filter((_, i) => r.excluded[i]));
    check(saved.testClasses, C().test[k - 1]);
    return { compared, differ, shape };
  }

  /** For automated checks: what the view shows, at full precision. */
  function inspect() {
    if (!active()) return null;
    const r = R();
    const k = lv();
    const blind = hidden();
    return {
      definition: C().definition,
      lv: k,
      best: r.cv.best,
      maxComponents: r.pls.maxComponents,
      order: C().order.slice(),
      cv: { accuracy: Array.from(r.cv.accuracy), balancedAccuracy: Array.from(r.cv.balancedAccuracy), mcc: Array.from(r.cv.mcc) },
      calibration: C().calibration[k - 1].slice(),
      excluded: Array.from(r.excluded),
      test: C().test[k - 1].slice(),
      cvConfusion: { classes: C().cvScore.classes.slice(), counts: C().cvScore.confusion.map((row) => row.slice()) },
      // Of a classifier of a recipe: what "Class scores" shows of each sample.
      ...(single() ? { own: { cal: Array.from(C().own.cal), test: blind ? null : Array.from(C().own.test) } } : {}),
      // What the page shows of the test set: nothing while blind.
      testTruth: blind ? null : C().testTruth.slice(),
      testMetrics: blind || !r.nTest ? null : { accuracy: C().testCurve.accuracy[k - 1], balancedAccuracy: C().testCurve.balancedAccuracy[k - 1], mcc: C().testCurve.mcc[k - 1] },
      testConfusion: blind || !C().testScore ? null : { classes: C().testScore.classes.slice(), counts: C().testScore.confusion.map((row) => row.slice()) },
      tiles: Object.fromEntries(["ctile-lv", "ctile-cv-ba", "ctile-cv-acc", "ctile-test-ba", "ctile-test-acc"].map((id) => [id, $(id).textContent])),
      shownTestTable: $("table-test").textContent,
      point(chartName, set, index) {
        const chart = chartName === "classScores" ? scoresChart : cvChart;
        const rect = chart.canvas.getBoundingClientRect();
        if (chartName === "classCv") return { x: rect.left + chart.sx(index), y: rect.top + chart.sy(r.cv.balancedAccuracy[index - 1]) };
        const points = scorePoints();
        return { x: rect.left + chart.sx(points[set].x[index]), y: rect.top + chart.sy(points[set].y[index]) };
      },
    };
  }

  return { update, clear, agrees, colour, classText, className, definitionText, selectionDetail, updateTables, code, classSource, recipe, runCode, predictionsCsv, savedResults, compareSaved, inspect, classed, drawClassPoints, legend };
}

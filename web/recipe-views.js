// What the page shows of a model that only a recipe brings (analysis.js
// RECIPE_MODELS): app.js loads this module with the first such model, and for
// the Stop of a long fit with a recipe.
//
//   - Cards that such a model has nothing for keep their title and say in one
//     sentence why they are empty (show()).
//   - "Class scores" of a classifier, in the place of the PLS-DA scores:
//     classify.js draws the chart with what is here.
//   - The Stop (offerStop(), endStop()): fixed at the bottom edge, so that it
//     moves nothing.

import { padded } from "./plot.js";
import { greatest, least } from "./fit-core.js";
import { NOT_ASSIGNED, RECIPE_MODELS, isClassifier, isRecipeModel, recipeModelWords } from "./analysis.js";
import { placeOf } from "./page-state.js";

/** The cards below the plots: the title, and the <details> that holds the rest. */
const WIDE = {
  "diagnostics-panel": ["diagnostics-title", "these diagnostics are of PLS and PCR models."],
  "checks-panel": ["checks-title", "these checks are of PLS and PCR models."],
  "transfer-panel": ["transfer-title", "the transfer is of PLS and PCR models."],
};

export function attachRecipeViews(host) {
  const { $ } = host;
  const kind = () => host.result()?.pls.model;
  const name = () => RECIPE_MODELS[kind()].name;
  const line = (tag, props = {}) => Object.assign(document.createElement(tag), props);

  // ------------------------------------------------------------ cards that are empty

  /** Why there is no curve over the number of components. */
  function noCurve() {
    const counts = recipeModelWords({ ...host.recipe().model, neighbors: null }).split(" with ")[1];
    return `Empty with ${name()}: ${counts ? `the recipe sets its number of components (${counts}), and the page fits no other.` : "it has no number of components to choose."}`;
  }

  const texts = new Map(); // what a text of the page was before this module changed it
  function put(id, text) {
    if (!texts.has(id)) texts.set(id, [...$(id).childNodes]);
    $(id).textContent = text;
  }

  /** Each card that is empty with the model on screen says so; with a model of the controls, all is as it was. */
  function show() {
    const reduced = isRecipeModel(kind());
    const classes = reduced && isClassifier(kind());
    for (const [id, [title, why]] of Object.entries(WIDE)) {
      const panel = $(id);
      const card = panel.closest("section");
      card.classList.toggle("no-view", reduced);
      card.querySelector(".no-view-why")?.remove();
      if (!reduced) continue;
      const box = line("div", { className: "no-view-why" });
      box.append(line("h2", { textContent: $(title).textContent }), line("p", { className: "hint", textContent: `Empty with ${name()}: ${why}` }));
      card.append(box);
    }
    const curve = $("chart-class-cv").closest("section");
    curve.classList.toggle("no-view", classes);
    if (!classes) {
      for (const [id, nodes] of texts) $(id).replaceChildren(...nodes);
      texts.clear();
      $("chart-class-scores").setAttribute("aria-label", "Scores of the PLS-DA model on its first two latent variables, coloured by class, with the class centroids");
    }
    if (!reduced) return;
    if (classes) {
      put("class-cv-title", "Choosing the number of components");
      $("class-cv-hint").textContent = noCurve();
      put("class-scores-title", "Class scores");
      $("chart-class-scores").setAttribute("aria-label", `${classLabels().y}, for every ${host.noun()}, side by side by true class`);
      put("class-note-title", `Not shown for ${name()}`);
      put("class-note", `Outlier statistics, regression coefficients and VIP, Sample diagnostics, Model checks and Calibration transfer are of regression models.${host.hasResponse() ? ` To see them, use the controls instead (under ${placeOf("Preprocessing")}) and choose PLS or PCR.` : ""}`);
      return;
    }
    $("rmse-title").textContent = "Choosing the number of components";
    $("rmse-hint").textContent = noCurve();
    $("table-lv-title").textContent = "Table: errors of the model";
    $("outliers-hint").textContent = `Empty with ${name()}: T² and Q are of the components of PLS and PCR models.`;
    if (!host.result().pls.coef) $("coef-hint").textContent = `Empty with ${name()}: the page has coefficients of PLS, PCR and MLR only.`;
  }

  // ------------------------------------------------------------ class scores

  const own = () => host.result().classes.own;
  const byDistance = () => own().measure === "distance";
  const votes = () => (kind() === "knn" ? "share of the votes" : "probability");
  const testShown = () => host.hasTest() && !host.testHidden() && host.visibleSets().includes("test");
  /** The classes along x, in display order; those that only test samples have come last, once these can be seen. */
  function bands() {
    const { order, testTruth } = host.result().classes;
    const names = order.filter((label) => label !== NOT_ASSIGNED);
    return testShown() ? [...new Set([...names, ...testTruth])] : names;
  }

  /**
   * Where each sample is drawn: x from 0 to 1 by its true class (each has an
   * equal part, calibration left of test), y how clearly it is of that class. A sample
   * without a value, and a test sample while its class is hidden, is at
   * infinity, where nothing is drawn or tapped.
   */
  function classPoints() {
    const { truth, testTruth } = host.result().classes;
    const names = bands();
    const place = (labels, values, [low, high], shown = true) => {
      const members = new Map(names.map((label) => [label, labels.flatMap((other, i) => (other === label ? [i] : []))]));
      const x = new Float64Array(labels.length).fill(Infinity);
      if (shown) names.forEach((label, k) => members.get(label).forEach((i, at, all) => (x[i] = (k + low + ((at + 0.5) / all.length) * (high - low)) / names.length)));
      return { x, y: Float64Array.from(labels, (_, i) => (shown && Number.isFinite(values[i]) ? values[i] : Infinity)) };
    };
    const test = testShown();
    return { cal: place(truth, own().cal, test ? [0.04, 0.68] : [0.04, 0.96]), test: place(testTruth, own().test, [0.74, 0.96], test) };
  }

  function classDomain() {
    const { cal, test } = classPoints();
    const values = [...cal.y, ...test.y].filter(Number.isFinite);
    const range = byDistance() ? padded(Math.min(0, least(values)), Math.max(0, greatest(values)), 0.08) : [-1.08, 1.08];
    // (Without 0 and 1, so without ticks: the names of the classes stand in their place.)
    return [[0.001, 0.999], range];
  }

  const classLabels = () => ({ x: `${host.noun(true).replace(/^./, (c) => c.toUpperCase())} by true class`, y: byDistance() ? "Distance to its own class (log₁₀)" : kind() === "knn" ? "Votes for its own class" : "Lead of its own class" });

  function classHint() {
    const one = host.noun();
    const how = byDistance()
      ? `The distance of each ${one} to its own class, over the limit of that class, as a power of ten. At 0 or below, its own class accepts it. ${host.recipe().model.predictionRule === "strict" ? "It is assigned only if no other class accepts it too." : "It is assigned to the nearest class."}`
      : `For each ${one}, the ${votes()} of its own class minus the highest of the other classes. Above 0, its own class wins.${kind() === "knn" ? " At 0, another class has as many votes." : ""}`;
    const { nIncluded, n } = host.result();
    return `${how} Calibration ${host.noun(true)} are from the folds that left them out${n > nIncluded ? ", excluded ones as new samples" : ""}.${host.hasTest() && host.testHidden() ? ` Test ${host.noun(true)} are not drawn while blind, as their place would show their class.` : ""}`;
  }

  /** The points, with a line between the classes and one where the decision is. */
  function drawClasses(ctx, chart, { points, draw }) {
    const p = chart.plot;
    ctx.lineWidth = 1;
    ctx.strokeStyle = chart.theme.grid;
    ctx.beginPath();
    for (let k = 1; k < bands().length; k++) {
      const x = Math.round(chart.sx(k / bands().length)) + 0.5;
      ctx.moveTo(x, p.y);
      ctx.lineTo(x, p.y + p.h);
    }
    ctx.stroke();
    ctx.strokeStyle = chart.theme.ink2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    const zero = Math.round(chart.sy(0)) + 0.5;
    ctx.moveTo(p.x, zero);
    ctx.lineTo(p.x + p.w, zero);
    ctx.stroke();
    ctx.setLineDash([]);
    draw(ctx, chart, points);
  }

  /** The names of the classes under the plot, each cut to its room; none where there is no room for them (the legend has them). */
  function nameClasses(ctx, chart, name) {
    const p = chart.plot;
    const names = bands();
    const room = p.w / names.length - 8;
    if (room < 28) return;
    ctx.font = `12px ${chart.theme.font}`;
    ctx.fillStyle = chart.theme.ink2;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    names.forEach((label, k) => {
      let text = name(label);
      while (text.length > 2 && ctx.measureText(text).width > room) text = `${text.replace(/…$/, "").slice(0, -1)}…`;
      ctx.fillText(text, chart.sx((k + 0.5) / names.length), p.y + p.h + 7);
    });
  }

  /** The value of a sample, for its tip. */
  function classRow({ set, index }) {
    const value = own()[set][index];
    const text = Number.isFinite(value) ? value.toFixed(3).replace("-", "−") : "–";
    return [byDistance() ? "Distance to its own class (log₁₀)" : `Lead of its own class (${votes()})`, text];
  }

  // ------------------------------------------------------------ Stop

  let bar = null;
  function offerStop(stop) {
    bar?.remove();
    bar = line("div", { className: "fit-bar", id: "fit-bar" });
    const button = line("button", { type: "button", id: "fit-stop", textContent: "Stop" });
    button.addEventListener("click", () => {
      button.disabled = true;
      stop();
    });
    bar.append(line("span", { textContent: "Fitting the model…" }), button);
    bar.setAttribute("role", "status");
    document.body.append(bar);
  }
  function endStop() {
    bar?.remove();
    bar = null;
  }

  return { show, classPoints, classDomain, classLabels, classHint, drawClasses, nameClasses, classRow, offerStop, endStop, stopOffered: () => Boolean(bar) };
}

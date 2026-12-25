// The Batches card: which batches train and which are held out in every fold,
// drawn as a map (a row per fold, a column per batch as wide as its rows, the
// test batches in a row of their own) and listed in a table, with each
// batch's error. Loaded only for a study with batches. The entries come from
// the page (host.data, made with batches.js batchTable); nothing is computed
// here. After PATworks' +plot/splits.m, by batch instead of by sample.
//
// And the panel under Batches where a person gives batches: a table of ids and
// batches, a pattern in the sample ids, or runs of rows (attachBatchPanel).
// Loaded with the first of the two that is needed.

const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";

/** Beyond this many calibration batches the table comes first; beyond this many folds there is no map. */
export const TABLE_FIRST = 60;
export const MAX_MAP_FOLDS = 100;
const NARROWEST = 6; // px of the smallest batch; the map scrolls inside its card when that makes it wide
const WIDEST = 4000; // px of the whole map
const LABELS = 58; // px for the names of the folds
const NAMES = 18; // px for the names of the batches, over the map
const TEXT = 6.6; // px of one character of a name, about

function element(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}
function shape(tag, props = {}, text = null) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  if (text !== null) node.textContent = text;
  return node;
}
/** One rectangle of a path, rounded to a tenth of a pixel. */
const box = (x, y, w, h) => `M${x.toFixed(1)} ${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}z`;

/**
 * The map's geometry: { width, height, scale, columns, tests, folds, paths }.
 * columns and tests: { entry, x, w }, in px. paths: per kind ("train",
 * "held", "excluded", "test", "both") the SVG path of all its rectangles.
 */
export function mapLayout(entries, width) {
  const cal = entries.filter((entry) => entry.set === "cal");
  const test = entries.filter((entry) => entry.set === "test");
  const size = ({ rows, excluded }) => rows + excluded;
  const total = (list) => list.reduce((sum, entry) => sum + size(entry), 0);
  const longest = Math.max(total(cal), total(test));
  const scale = Math.max(width / longest, Math.min(NARROWEST / entries.reduce((least, entry) => Math.min(least, size(entry)), Infinity), WIDEST / longest));
  const place = (list) => {
    let x = 0;
    return list.map((entry) => {
      const w = size(entry) * scale;
      x += w;
      return { entry, x: x - w, w };
    });
  };
  const columns = place(cal);
  const tests = place(test);
  const folds = [...new Set(cal.flatMap((entry) => entry.parts.map(([fold]) => fold)))].sort((a, b) => a - b);
  const pitch = folds.length <= 10 ? 26 : folds.length <= 20 ? 20 : 14;
  const bar = pitch - (pitch > 14 ? 4 : 2);
  const paths = { train: "", held: "", excluded: "", test: "", both: "" };
  // A white gap between batches, where they are wide enough for one.
  const add = (kind, x, w, y, last) => (paths[kind] += box(x, y, Math.max(0.6, w - (last && w > 4 ? 2 : 0)), bar));
  const both = ({ x, w }, y) => (paths.both += box(x + 1, y + 1, Math.max(1, w - (w > 4 ? 4 : 2)), bar - 2));
  folds.forEach((fold, row) => {
    const y = NAMES + row * pitch;
    for (const column of columns) {
      const { parts, excluded } = column.entry;
      const runs = []; // [kind, rows], neighbours of one kind joined
      for (const [of, rows] of parts) {
        const kind = of === fold ? "held" : "train";
        if (runs.at(-1)?.[0] === kind) runs.at(-1)[1] += rows;
        else runs.push([kind, rows]);
      }
      if (excluded) runs.push(["excluded", excluded]);
      let x = column.x;
      runs.forEach(([kind, rows], k) => {
        add(kind, x, rows * scale, y, k === runs.length - 1);
        x += rows * scale;
      });
      if (column.entry.split && parts.some(([of]) => of === fold)) both(column, y);
    }
  });
  const foldsEnd = NAMES + folds.length * pitch;
  const testAt = foldsEnd + 8 + NAMES;
  for (const column of tests) {
    add("test", column.x, column.w, testAt, true);
    if (column.entry.shared) both(column, testAt);
  }
  return { width: Math.max(width, longest * scale), height: tests.length ? testAt + bar + 4 : foldsEnd + 2, scale, columns, tests, folds, paths, pitch, bar, foldsEnd, testAt };
}

/**
 * host: { data, tip, hideTip, fillTable, fixed, signed, withUnit, download }.
 * data(): null when no model with batches is on screen, else { entries (of
 * batchTable, with rmse, bias and, for PLS-DA, correct), numFolds, key (of the
 * study), words (what the design does), note (under the table), noun, nouns,
 * unit (of the response), hidden (the test results), classes (PLS-DA) }.
 */
export function attachBatchCard(host) {
  const card = $("batch-card");
  const legend = (id, key, text) => element("span", { id }, [element("i", { class: `key ${key}` }), text]);
  card.replaceChildren(
    element("div", { class: "card-head" }, [
      element("div", {}, [element("h2", { id: "batch-card-title", text: "Batches in training and held out" }), element("p", { class: "hint", id: "batch-map-hint" })]),
      element("div", { class: "legend", id: "batch-map-legend" }, [
        legend("batch-key-train", "map-train", "Training"),
        legend("batch-key-held", "map-held", "Held out"),
        legend("batch-key-excluded", "map-excluded", "Excluded"),
        legend("batch-key-test", "map-test", "Test set"),
        legend("batch-key-both", "map-both", "Batch on both sides"),
      ]),
    ]),
    element("p", { class: "hint", id: "batch-map-more", hidden: "" }),
    element("div", { class: "split-map", id: "batch-map" }),
    element("p", { class: "batch-detail", id: "batch-detail", "aria-live": "polite" }),
    element("details", { id: "batch-table-panel" }, [
      element("summary", { text: "Table: every batch, its folds and its error" }),
      element("p", { class: "hint", id: "batch-table-wide", text: "The table is wider than its card: scroll it sideways to see every column, up to Note." }),
      element("div", { class: "table-scroll batch-table", id: "batch-table-scroll" }, [element("table", { id: "table-batches" })]),
      element("p", { class: "hint", id: "batch-table-note" }),
      element("p", { class: "row export" }, [element("button", { type: "button", id: "batch-download", text: "Download the batches (CSV)" }), element("span", { class: "code-status", id: "batch-download-status", "aria-live": "polite" })]),
    ]),
  );
  $("batch-download").addEventListener("click", () => host.download($("batch-download-status")));

  let shown = null; // the data drawn
  let layout = null;
  let selected = null; // "cal:B1"
  let studyKey = null;
  let many = false; // more batches or folds than the map is for: the table comes first
  const keyOf = (entry) => `${entry.set}:${entry.batch}`;
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const inFolds = (entry) => (entry.parts.length > 6 ? `${entry.parts.length} folds` : entry.parts.map(([fold]) => fold + 1).join(", "));

  /** [name, value] of a batch's error, or [] where it has none. */
  function errorText(entry) {
    if (shown.classes) return entry.correct === null ? ["Correct", "hidden (blind)"] : ["Correct", `${entry.correct} of ${entry.rows}`];
    const name = entry.set === "cal" ? "RMSECV" : "RMSEP";
    return entry.set === "test" && shown.hidden ? [name, "hidden (blind)"] : [name, host.withUnit(host.fixed(entry.rmse))];
  }
  /** A batch in words. */
  function describe(entry) {
    const rows = plural(entry.rows, shown.noun, shown.nouns);
    const [name, value] = errorText(entry);
    const out = entry.excluded ? `, ${entry.excluded} excluded` : "";
    const biased = !shown.classes && Number.isFinite(entry.bias) ? `, bias ${host.withUnit(host.signed(entry.bias))}` : "";
    const error = entry.rows ? ` ${name} ${value}${biased}.` : "";
    if (entry.set === "test") return `Batch ${entry.batch}, test set: ${rows}.${error}${entry.shared ? " It is also in calibration, so this is not an error for a new batch." : ""}`;
    const where = !entry.rows
      ? "no row of it is in the model"
      : entry.split
        ? `held out in parts, in ${entry.parts.length > 6 ? inFolds(entry) : `folds ${inFolds(entry)}`}, so its other rows train the models that predict it`
        : `held out in fold ${inFolds(entry)}`;
    return `Batch ${entry.batch}, calibration: ${rows}${out}; ${where}.${error}${entry.shared ? " It is also in the test set." : ""}`;
  }

  function select(entry, focus = false) {
    selected = entry && keyOf(entry) !== selected ? keyOf(entry) : null;
    drawMap();
    if (focus) reveal();
    drawDetail();
    drawTable();
    if (focus && entry) [...$("table-batches").querySelectorAll("button")].find((button) => button.dataset.key === keyOf(entry))?.focus();
  }
  const selectedEntry = () => shown.entries.find((entry) => keyOf(entry) === selected) ?? null;
  function drawDetail() {
    const entry = selectedEntry();
    const text = entry ? describe(entry) : layout ? "Tap a batch to see its name, rows, folds and error." : "";
    if ($("batch-detail").textContent !== text) $("batch-detail").textContent = text;
  }

  // ------------------------------------------------------------ the map

  /** The batch under the pointer: any height over the folds, or the test row; the nearest one when they are narrow. */
  function batchAt(svg, event) {
    const at = svg.getBoundingClientRect();
    const [x, y] = [event.clientX - at.left, event.clientY - at.top];
    const list = layout.tests.length && y > layout.foldsEnd + 4 ? layout.tests : layout.columns;
    const last = list.at(-1);
    return x > last.x + last.w + 8 ? null : (list.find((column) => x < column.x + column.w) ?? last).entry;
  }

  /** Say so when a part of the map is out of view: its last row is the test set. */
  function sayMore() {
    const box = $("batch-map");
    const down = box.scrollHeight > box.clientHeight + 1;
    const sideways = box.scrollWidth > box.clientWidth + 1;
    $("batch-map-more").hidden = !layout || !(down || sideways);
    if (!layout) return;
    const ways = [...(down ? [`down to see every fold${layout.tests.length ? " and the test set" : ""}`] : []), ...(sideways ? ["sideways to see every batch"] : [])];
    const text = `The map is larger than its frame: scroll it ${ways.join(", and ")}.`;
    if ($("batch-map-more").textContent !== text) $("batch-map-more").textContent = text;
  }
  /** Scroll the map to the batch chosen in the table, when it is out of view. */
  function reveal() {
    const box = $("batch-map");
    const column = layout && [...layout.columns, ...layout.tests].find(({ entry }) => keyOf(entry) === selected);
    if (!column) return;
    const { x, w, entry } = column;
    if (x + w <= box.scrollLeft || x >= box.scrollLeft + box.clientWidth - LABELS) box.scrollLeft = x;
    // A test batch is in the last row; of a calibration batch, the first fold that holds it out.
    const top = entry.set === "test" ? layout.testAt : NAMES + layout.folds.indexOf(entry.parts[0]?.[0]) * layout.pitch;
    if (top < box.scrollTop || top + layout.bar > box.scrollTop + box.clientHeight) box.scrollTop = top - NAMES;
  }

  function drawMap() {
    const box = $("batch-map");
    const folds = new Set(shown.entries.flatMap((entry) => entry.parts.map(([fold]) => fold))).size;
    box.hidden = folds > MAX_MAP_FOLDS;
    if (box.hidden) {
      box.replaceChildren();
      layout = null;
      sayMore();
      return;
    }
    const scrolled = box.scrollLeft;
    layout = mapLayout(shown.entries, Math.max(120, box.clientWidth - LABELS));
    const { width, height, columns, tests, paths, pitch, bar, testAt } = layout;
    const names = shape("svg", { class: "map-folds", width: LABELS, height, "aria-hidden": "true" });
    layout.folds.forEach((fold, row) => names.append(shape("text", { x: 0, y: NAMES + row * pitch + bar / 2, "dominant-baseline": "central" }, `Fold ${fold + 1}`)));
    if (tests.length) names.append(shape("text", { x: 0, y: testAt + bar / 2, "dominant-baseline": "central" }, "Test set"));
    const svg = shape("svg", { class: "map", id: "chart-batches", width, height, role: "img", "aria-label": `Split map: ${plural(layout.folds.length, "fold", "folds")} by ${plural(columns.length, "calibration batch", "calibration batches")}${tests.length ? `, and ${plural(tests.length, "test batch", "test batches")}` : ""}. ${shown.words} The table below it lists every batch.` });
    // Told apart by pattern as well as colour.
    const pattern = (id, size, turn, ...marks) => {
      const node = shape("pattern", { id, width: size, height: size, patternUnits: "userSpaceOnUse", patternTransform: `rotate(${turn})` });
      node.append(...marks);
      return node;
    };
    const defs = shape("defs");
    defs.append(
      pattern("map-held", 6, 45, shape("rect", { width: 6, height: 6, class: "held" }), shape("rect", { width: 2, height: 6, class: "gap" })),
      pattern("map-excluded", 5, -45, shape("rect", { width: 1, height: 5, class: "excluded" })),
      pattern("map-test", 6, 0, shape("rect", { width: 6, height: 6, class: "test" }), shape("circle", { cx: 3, cy: 3, r: 1.1, class: "gap" })),
    );
    svg.append(defs);
    // A pattern with the plain colour behind it, for a browser that does not find the pattern; set here, not in
    // style.css, where some browsers look for "#map-held" in the style sheet instead of the page.
    const plain = { held: "--series-2", excluded: "--ink-2", test: "--series-3" };
    for (const kind of ["train", "held", "excluded", "test", "both"]) {
      if (!paths[kind]) continue;
      const path = shape("path", { class: `map-${kind}`, d: paths[kind] });
      if (plain[kind]) path.style.fill = `url("#map-${kind}") var(${plain[kind]})`;
      svg.append(path);
    }
    for (const [list, y] of [[columns, 0], [tests, testAt - NAMES]]) {
      for (const { entry, x, w } of list) if (String(entry.batch).length * TEXT + 1 <= w) svg.append(shape("text", { x: x + (w - 2) / 2, y: y + NAMES / 2, "text-anchor": "middle", "dominant-baseline": "central" }, entry.batch));
    }
    const chosen = [...columns, ...tests].find(({ entry }) => keyOf(entry) === selected);
    if (chosen) {
      const ofTest = chosen.entry.set === "test";
      const [top, bottom] = ofTest ? [testAt - 3, height - 1] : [NAMES - 3, layout.foldsEnd];
      svg.append(shape("rect", { class: "map-selected", x: Math.max(1, chosen.x - 1), y: top, width: Math.max(4, Math.min(chosen.w, width - chosen.x - 1)), height: bottom - top, rx: 2 }));
    }
    svg.addEventListener("click", (event) => {
      host.hideTip();
      const entry = batchAt(svg, event);
      if (entry) select(entry);
    });
    svg.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse") return;
      const entry = batchAt(svg, event);
      if (!entry) return host.hideTip();
      host.tip(event, `Batch ${entry.batch}${entry.set === "test" ? " (test set)" : ""}`, [
        [shown.nouns.charAt(0).toUpperCase() + shown.nouns.slice(1), `${entry.rows}${entry.excluded ? ` (${entry.excluded} excluded)` : ""}`],
        ...(entry.parts.length ? [["Held out in fold", inFolds(entry)]] : []),
        ...(entry.rows ? [errorText(entry)] : []),
      ]);
    });
    svg.addEventListener("pointerleave", host.hideTip);
    box.replaceChildren(names, svg);
    box.scrollLeft = scrolled;
    sayMore();
  }

  // ------------------------------------------------------------ the table

  /** Say so when columns are out of view. */
  const sayWide = () => ($("batch-table-wide").hidden = $("batch-table-scroll").scrollWidth <= $("batch-table-scroll").clientWidth + 1);
  /** Filled when it is open. */
  function drawTable() {
    const table = $("table-batches");
    if (!$("batch-table-panel").open) return table.replaceChildren();
    const unit = (name) => (shown.unit ? `${name}, ${shown.unit}` : name);
    const errors = shown.classes ? ["Correct"] : [unit("Error"), "Bias"];
    host.fillTable(
      table,
      ["Batch", "Set", "Rows", "Excluded", "Folds", ...errors, "Note"],
      shown.entries.map((entry) => {
        const button = element("button", { type: "button", class: "row-id", text: entry.batch, "data-key": keyOf(entry), "aria-pressed": String(keyOf(entry) === selected) });
        button.addEventListener("click", () => select(entry, true));
        const hide = entry.set === "test" && shown.hidden;
        const numbers = shown.classes ? [hide ? "hidden" : `${entry.correct} of ${entry.rows}`] : hide ? ["hidden", "hidden"] : [host.fixed(entry.rmse, 4), Number.isFinite(entry.bias) ? host.signed(entry.bias, 4) : "–"];
        const note = [entry.split ? "split across folds" : "", entry.shared ? (entry.set === "test" ? "also in calibration" : "also in the test set") : ""].filter(Boolean).join(", ");
        return [button, entry.set === "cal" ? "Calibration" : "Test", String(entry.rows), String(entry.excluded), entry.parts.length ? inFolds(entry) : "–", ...numbers, note];
      }),
      shown.entries.findIndex((entry) => keyOf(entry) === selected),
    );
    sayWide();
  }

  function draw() {
    const { entries } = shown;
    const has = (test) => entries.some(test);
    $("batch-key-excluded").hidden = !has((entry) => entry.excluded);
    $("batch-key-test").hidden = !has((entry) => entry.set === "test");
    $("batch-key-both").hidden = !has((entry) => entry.split || (entry.set === "test" && entry.shared));
    drawMap();
    $("batch-map-legend").hidden = !layout;
    $("batch-map-hint").textContent = `${layout ? "One row per fold, one column per batch, as wide as its rows. " : `No map: ${shown.numFolds} folds are too many rows to read; the table has every batch. `}${shown.words}`;
    $("batch-table-note").textContent = shown.note;
    drawDetail();
    drawTable();
  }

  $("batch-table-panel").addEventListener("toggle", () => shown && drawTable());
  // Drawn to the width it has; again when that changes (a rotated iPad, a resized window).
  let drawnAt = 0;
  let resizing = 0;
  new ResizeObserver(() => {
    const width = card.clientWidth;
    if (!shown || card.hidden) return;
    // In the next frame: what these change resizes the card itself, which an observer may not do in its own callback (a window error event, on every resize).
    cancelAnimationFrame(resizing);
    resizing = requestAnimationFrame(() => {
      if (!shown || card.hidden) return;
      if (width === drawnAt) return sayMore(); // (the map's height follows the window's)
      drawnAt = width;
      drawMap();
      sayWide();
    });
  }).observe(card);

  /** Follow the model on screen; hidden without batches. */
  function update() {
    shown = host.data();
    card.hidden = !shown;
    if (!shown) {
      for (const id of ["batch-map", "table-batches"]) $(id).replaceChildren();
      for (const id of ["batch-map-hint", "batch-detail", "batch-table-note", "batch-download-status"]) $(id).textContent = "";
      layout = null;
      studyKey = null;
      selected = null;
      return;
    }
    const before = many;
    many = shown.entries.filter((entry) => entry.set === "cal").length > TABLE_FIRST || shown.numFolds > MAX_MAP_FOLDS;
    card.classList.toggle("table-first", many);
    if (shown.key !== studyKey) {
      studyKey = shown.key;
      selected = null;
      $("batch-table-panel").open = many;
    } else if (shown.numFolds > MAX_MAP_FOLDS || (many && !before)) $("batch-table-panel").open = true; // (other batches given: more than the map is for)
    $("batch-download-status").textContent = "";
    if (!selectedEntry()) selected = null;
    draw();
  }

  /** For checks: the entries, what is selected and where a batch is drawn in the window. */
  const inspect = () =>
    shown && {
      ...structuredClone(shown),
      selected,
      map: layout && {
        folds: layout.folds.length,
        width: layout.width,
        drawn: Object.fromEntries(Object.entries(layout.paths).map(([kind, path]) => [kind, path.split("M").length - 1])),
        columns: [...layout.columns, ...layout.tests].map(({ entry, x, w }) => {
          const at = $("chart-batches").getBoundingClientRect();
          return { key: keyOf(entry), w, x: at.left + x + w / 2, y: at.top + (entry.set === "test" ? layout.testAt + layout.bar / 2 : NAMES + layout.bar / 2) };
        }),
      },
    };
  return { update, inspect };
}

// ------------------------------------------------------------ where the batches come from

const PANELS = {
  samples: {
    help: "A column that the file was read with as sample information. Every sample needs an entry in it; equal entries are one batch.",
  },
  table: {
    help: 'A CSV file with a column of sample ids (headed id, sample, name or file) and one of batches. Every sample must be in it once.',
  },
  pattern: {
    label: "Pattern",
    placeholder: "{batch}-*",
    help: "The whole id must match. {batch} is the batch (letters, digits and full stops), * any text, # digits, anything else itself: {batch}-*, Run#_{batch}_*.",
  },
  runs: {
    label: "Rows",
    placeholder: "12, or 12, 12, 9",
    help: "The rows of every batch, or the length of every run, in the order of the file, calibration and test together. Only correct if the rows are in measurement order.",
  },
};

/**
 * host: { propose, apply, suggest, readTable, columns, close }. propose(kind, given):
 * what these batches would be, { text, notes, problem }; apply(kind, given):
 * use them, a promise of "" or why not; suggest(): a pattern for the ids, or
 * null; readTable(file): a promise of { table, file, note } or { problem };
 * columns(): the headers of the columns that can be batches.
 * Nothing is applied that was not shown first.
 */
export function attachBatchPanel(host) {
  const panel = $("batch-panel");
  let kind = null;
  let given = null; // what the preview on screen is of; null when there is none that can be applied
  let timer = null;
  let turn = 0; // counts openings and files, so that a table read late is not taken for this one

  const status = (text) => ($("batch-panel-status").textContent = text);
  const forget = () => {
    clearTimeout(timer);
    given = null;
    $("batch-apply").disabled = true;
  };
  function preview(next) {
    forget();
    const { text, notes, problem } = host.propose(kind, next);
    $("batch-preview").textContent = problem ?? [text, ...notes].join(" ");
    $("batch-preview").classList.toggle("batch-problem", Boolean(problem));
    if (problem) return;
    given = next;
    $("batch-apply").disabled = false;
  }
  function clearPreview() {
    forget();
    $("batch-preview").textContent = "";
  }
  const typed = () => ($("batch-given").value.trim() ? preview($("batch-given").value) : clearPreview());

  async function readTable(file) {
    clearPreview();
    const mine = ++turn;
    status(`Reading ${file.name}…`);
    const read = await host.readTable(file);
    if (mine !== turn) return;
    status("");
    $("batch-table-name").textContent = file.name;
    if (read.problem) {
      $("batch-preview").textContent = read.problem;
      $("batch-preview").classList.add("batch-problem");
    } else preview(read);
  }
  async function apply() {
    if (given === null) return;
    const mine = turn;
    $("batch-apply").disabled = true;
    const why = await host.apply(kind, given);
    if (mine !== turn || !why) return;
    status(why);
    $("batch-apply").disabled = given === null;
  }

  function open(next) {
    turn++;
    clearTimeout(timer);
    kind = next;
    given = null;
    const { label, placeholder, help } = PANELS[kind];
    const columns = kind === "samples" ? host.columns() : null;
    const row = element("div", { class: "row" });
    if (kind === "table") {
      const input = element("input", { type: "file", id: "batch-table-open", class: "visually-hidden", accept: ".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values" });
      input.addEventListener("change", () => {
        const [file] = input.files ?? [];
        if (file) readTable(file);
        input.value = "";
      });
      row.append(input, element("label", { class: "button", for: "batch-table-open", text: "Choose the table…" }), element("span", { class: "hint", id: "batch-table-name" }));
    } else if (columns) {
      const select = element("select", { id: "batch-given", style: "max-width: 100%", "aria-label": "Column", "aria-describedby": "batch-panel-help" });
      for (const name of columns) select.append(new Option(name.length > 60 ? `${name.slice(0, 59)}…` : name, name));
      select.addEventListener("change", () => {
        status("");
        preview(select.value);
      });
      row.append(select);
    } else {
      const input = element("input", { type: "text", id: "batch-given", "aria-label": label, "aria-describedby": "batch-panel-help", placeholder, autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", maxlength: kind === "pattern" ? "200" : "20000" });
      input.addEventListener("input", () => {
        forget(); // what is shown is of the text before, and so is the status (a suggestion, why it was not used)
        status("");
        timer = setTimeout(typed, 200);
      });
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        typed();
      });
      row.append(input);
    }
    const use = element("button", { type: "button", class: "primary", id: "batch-apply", text: "Use these batches", disabled: "" });
    const cancel = element("button", { type: "button", id: "batch-cancel", text: "Cancel" });
    use.addEventListener("click", apply);
    cancel.addEventListener("click", () => host.close());
    panel.replaceChildren(
      row,
      element("p", { class: "hint", id: "batch-panel-help", text: help }),
      element("p", { class: "hint", id: "batch-preview", "aria-live": "polite" }),
      element("div", { class: "row" }, [use, cancel, element("span", { class: "code-status", id: "batch-panel-status", "aria-live": "polite" })]),
    );
    panel.hidden = false;
    if (columns) preview($("batch-given").value);
    const suggestion = kind === "pattern" ? host.suggest() : null;
    if (suggestion) {
      $("batch-given").value = suggestion;
      typed();
      status("A suggestion from the ids: check that it means the batch.");
    }
    (kind === "table" ? $("batch-table-open") : $("batch-given")).focus();
  }
  function close() {
    turn++;
    clearTimeout(timer);
    kind = null;
    given = null;
    panel.hidden = true;
    panel.replaceChildren();
  }
  return { open, close };
}

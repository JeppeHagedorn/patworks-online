// What a file says of its samples, in the page: the table Samples (every
// sample with its set, reference value, batch and the columns of the file) and
// Colour by, the list above the spectra that colours them and the PCA scores
// by a column. The page loads it with the first study whose columns the person
// chose (columns-card.js, which also says what may be shown).
//
// While any study of the file hides its test set, the test samples' entries
// that hold results stay hidden: the table says so and sorts these rows last,
// in the order of the file, and no such column gives a colour. This is asked
// anew at every drawing (now): another tab may have hidden them since.

import { PALETTE, SHAPES, shapeMarker, shapeSvg } from "./classify.js";
import { rampColor, rampGradient, readTheme } from "./plot.js";
import { whenReleased } from "./press.js";
import { entryText, isMissing } from "./sample-table.js";

const $ = (id) => document.getElementById(id);
/** Rows of the table on screen at once. */
const PAGE = 50;
/** More values of a text than this have no colours of their own. */
const COLOURS = PALETTE.light.length;
const HIDDEN = "hidden (blind)";
const NONE = "no entry";
const natural = new Intl.Collator("en", { numeric: true }).compare;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const clipped = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

const STYLE = `
#colour-by { max-width: 15em; }
#samples-card tbody tr { cursor: pointer; }
#samples-card th { padding: 0 14px 0 0; }
#samples-card th button { min-height: 44px; min-width: 44px; height: auto; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: inherit; }
#samples-card td { padding: 0 14px 0 0; height: 44px; max-width: 22em; overflow: hidden; text-overflow: ellipsis; border-bottom: 1px solid var(--grid); }
#samples-card :is(th, td):first-child { position: sticky; left: 0; background: var(--surface); }
.legend-room { display: grid; align-items: start; }
.legend-room > * { grid-area: 1 / 1; min-width: 0; }
#samples-card td button.row-id { height: 44px; min-width: 44px; max-width: 14em; padding: 0; border: 0; background: none; color: inherit; text-align: left; overflow: hidden; text-overflow: ellipsis; }
#samples-card :is(th, td).words { text-align: left; }`;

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

const scales = new WeakMap();
/** How a column gives colours: { kinds } of a text, { from, to } (rows) of numbers and times, or { none }, why it cannot. `missing`: whether an entry is. */
function scaleOf(column) {
  if (scales.has(column)) return scales.get(column);
  const { type, values } = column;
  const rows = [...values.keys()].filter((i) => !isMissing(values[i]));
  const scale = { missing: rows.length < values.length };
  if (!rows.length) scale.none = "has no entries";
  else if (type === "text") {
    scale.kinds = [...new Set(rows.map((i) => values[i]))].sort(natural);
    if (scale.kinds.length > COLOURS) scale.none = `has ${scale.kinds.length} values; colours tell ${COLOURS} apart`;
  } else {
    [scale.from, scale.to] = [rows[0], rows[0]];
    for (const i of rows) {
      if (values[i] < values[scale.from]) scale.from = i;
      if (values[i] > values[scale.to]) scale.to = i;
    }
  }
  scales.set(column, scale);
  return scale;
}

/**
 * host: { info, state, rows, classMode, hidden, isExcluded, select, redraw }.
 * rows(): the study that the model on screen was fitted on, { cal, test, info }; hidden():
 * whether the study on screen hides its test set; redraw(): the page again.
 */
export function attachSamples(host) {
  let owner = null; // the columns of the study on screen (study.info.columns)
  let chosen = ""; // the header of the column that gives the colours; "": the reference values. Not saved.
  let sort = null; // { at, name, down }: by which column of the table
  let first = 0; // the first row on screen
  let names = []; // the headers of the table on screen
  let seen = null; // what list() said, for this task

  /** What may be shown of the columns, or null for a study without: asked once per task and state of the page. */
  function now() {
    const { columns = null } = host.info();
    if (columns !== owner) [owner, chosen, sort, first, seen] = [columns, "", null, 0, null];
    if (!owner) return null;
    if (seen?.at !== host.hidden()) {
      seen = { at: host.hidden(), ...owner.list() };
      queueMicrotask(() => (seen = null));
    }
    return seen;
  }
  const stateOf = (said) => JSON.stringify(said && [said.hidden, said.columns.map(({ hidden }) => hidden)]);

  // ------------------------------------------------------------ colours

  /** The column that gives the colours: { header, column, scale }, or null for the reference values. */
  function active() {
    if (!chosen || host.classMode()) return null;
    const one = now()?.columns.find(({ header }) => header === chosen);
    const scale = one && !one.hidden ? scaleOf(one.column) : null;
    return scale && !scale.none ? { ...one, scale } : null;
  }
  const rowAt = (set, index) => owner.row(host.rows()[set].ids[index]);
  function colourOf({ column, scale }, row, theme) {
    const value = column.values[row];
    if (isMissing(value)) return theme.ink2;
    if (scale.kinds) return PALETTE[theme.dark ? "dark" : "light"][scale.kinds.indexOf(value)];
    const [low, high] = [column.values[scale.from], column.values[scale.to]];
    return rampColor(high > low ? (value - low) / (high - low) : 0.5, theme.dark);
  }

  /** The PCA scores by a column of text: a colour and a shape per value, test samples hollow. False when another column, or none, gives the colours. */
  function drawPoints(ctx, chart, points) {
    const by = active();
    if (!by?.scale.kinds) return false;
    const { theme } = chart;
    for (const set of host.state().showTest ? ["cal", "test"] : ["cal"]) {
      const { x, y } = points[set];
      for (let i = 0; i < x.length; i++) {
        if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
        const out = host.isExcluded(set, i);
        const row = rowAt(set, i);
        const colour = out ? theme.ink2 : colourOf(by, row, theme);
        const kind = by.scale.kinds.indexOf(by.column.values[row]);
        const hollow = out || set === "test";
        shapeMarker(ctx, out || kind < 0 ? "circle" : SHAPES[kind % SHAPES.length], chart.sx(x[i]), chart.sy(y[i]), 4.5, hollow ? theme.surface : colour, hollow ? colour : theme.surface, out ? 1.5 : hollow ? 2 : 1);
      }
    }
    return true;
  }

  const select = element("select", { id: "colour-by" });
  const label = element("label", { class: "inline", "data-regression": "", for: "colour-by" }, ["Colour by ", select]);
  const legends = ["colour-legend-spectra", "colour-legend-pca"].map((id) => element("div", { class: "legend", id, "data-regression": "" }));
  const ramp = $("ramp").closest(".legend");
  const sets = $("chart-scores").closest("section").querySelector(".legend[data-regression]"); // (which marker is which set: not so with shapes for values)
  document.head.append(element("style", { text: STYLE }));
  for (const node of [label, ...legends]) node.hidden = true; // (until update(), which waits for the end of a press)
  // Each legend stands in a room as high as the highest that a choice can give, so that a choice moves nothing.
  const rooms = [ramp, sets].map((own, k) => {
    const room = element("div", { class: "legend-room", "data-regression": "" });
    own.before(room);
    room.append(own, legends[k]);
    return room;
  });
  rooms[0].before(label);
  let roomFor = "";
  select.addEventListener("change", () => {
    chosen = select.value;
    host.redraw();
  });

  /** What filled, hollow and grey mean where the shapes are of the values. */
  const marks = (theme, all = false) => {
    const { cal, test } = host.rows();
    const key = (hollow, colour, text) => element("span", {}, [shapeSvg("circle", colour, hollow), text]);
    const keys = [key(false, theme.ink, "Calibration (filled)"), ...(test.ids.length ? [key(true, theme.ink, "Test (hollow)")] : []), ...(all || cal.ids.some((_, i) => host.isExcluded("cal", i)) ? [key(true, theme.ink2, "Excluded (grey, hollow)")] : [])];
    const some = document.createDocumentFragment();
    some.append(...keys);
    return some;
  };
  /** The legend of one choice under Colour by, for the spectra (k = 0) or the scores. `all`: with every mark that it can have. */
  function legendParts({ column, scale, header }, k, theme, all) {
    const key = (...parts) => element("span", {}, parts);
    const end = (row) => key(clipped(entryText(column, row), 40));
    const strip = element("i", { class: "ramp" });
    strip.style.background = rampGradient(theme.dark);
    const parts = scale.kinds?.map((kind, j) => key(shapeSvg(k ? SHAPES[j % SHAPES.length] : "square", PALETTE[theme.dark ? "dark" : "light"][j]), clipped(kind, 40))) ?? [end(scale.from), strip, end(scale.to)];
    if (scale.missing) parts.push(key(shapeSvg("circle", theme.ink2), NONE));
    parts.unshift(key(`${clipped(header, 40)}:`));
    if (k && scale.kinds) parts.push(marks(theme, all));
    if (k && !scale.kinds) for (const mark of sets.children) parts.push(mark.cloneNode(true));
    return parts;
  }
  /** Room for every choice: their legends, not to be seen. (None of a column that is hidden.) */
  function keepRoom(theme) {
    const choices = host.rows() ? (now()?.columns ?? []).filter((one) => !one.hidden && !scaleOf(one.column).none) : [];
    const all = choices.map((one) => ({ ...one, scale: scaleOf(one.column) }));
    const want = JSON.stringify([all.map(({ header, scale }) => [header, scale.kinds ?? [scale.from, scale.to]]), host.rows()?.test.ids.length]);
    if (want === roomFor) return;
    roomFor = want;
    rooms.forEach((room, k) => {
      room.querySelectorAll("[aria-hidden]").forEach((one) => one.remove());
      for (const one of all) room.append(element("div", { class: "legend", "aria-hidden": "true", style: "visibility: hidden" }, legendParts(one, k, theme, true)));
    });
  }
  function drawLegends() {
    const by = active();
    const theme = readTheme(document.documentElement);
    for (const own of [ramp, sets]) own.style.visibility = by ? "hidden" : "";
    legends.forEach((legend, k) => {
      legend.hidden = !by;
      const parts = by ? legendParts(by, k, theme) : [];
      legend.replaceChildren(...parts); // (what it said can be hidden now)
    });
    keepRoom(theme);
  }
  function drawChoices(said) {
    label.hidden = !said?.columns.length;
    if (label.hidden) return;
    const why = ({ hidden, header, column }) => (hidden ? `${header}: ${HIDDEN}` : scaleOf(column).none ? `${header} ${scaleOf(column).none}` : "");
    const choices = [["", capital(host.info().responseName), ""], ...said.columns.map((one) => [one.header, one.header, why(one)])];
    if (select.dataset.choices !== JSON.stringify(choices)) {
      select.dataset.choices = JSON.stringify(choices);
      const options = choices.map(([value, text, no]) => Object.assign(new Option(clipped(no || text, 80), value), { disabled: no !== "" }));
      select.replaceChildren(...options);
    }
    if (chosen && !host.classMode() && !active()) chosen = ""; // (hidden since)
    select.value = chosen;
  }

  // ------------------------------------------------------------ the table

  const card = $("samples-card");
  const said = $("samples-said");
  const table = element("table", { id: "table-samples" });
  const count = element("span", { class: "hint", "aria-live": "polite" });
  const turn = (text, by) => {
    const button = element("button", { type: "button", text });
    button.addEventListener("click", () => {
      first += by;
      drawTable();
      if (button.disabled) (button === back ? next : back).focus();
    });
    return button;
  };
  const back = turn("Previous", -PAGE);
  const next = turn("Next", PAGE);
  const pages = element("div", { class: "log-pages" }, [back, next, count]);
  card.append(element("div", { class: "table-scroll" }, [table]), pages);
  card.addEventListener("toggle", () => drawTable());

  /** The columns of the table: { name, words (text), of(row): { value, text } }, with { hidden } for what may not be shown and { value: null } for no entry. */
  function columnsOf(said, rows) {
    const { cal, test } = rows;
    const { responseName, unit, batches } = rows.info; // (the batches of the model on screen)
    const isHidden = ({ id, set }) => (set === "test" && host.hidden()) || (said.hidden && said.isTest(id));
    const guarded = (column, one) => (column.hidden && isHidden(one) ? { hidden: true } : null);
    const own = (column) => ({
      name: column.header,
      words: column.column.type === "text",
      of: (one) => guarded(column, one) ?? { value: isMissing(column.column.values[one.row]) ? null : column.column.values[one.row], text: entryText(column.column, one.row) },
    });
    const parts = { cal, test };
    // (The batches in use can be another column of the file: what that holds is hidden here too.)
    const source = said.columns.find(({ header }) => header === batches?.source.column) ?? {};
    const calibrated = [cal, test].some(({ y }) => y.some(Number.isFinite));
    return [
      { name: "Sample", words: true, of: ({ id }) => ({ value: id, text: id }) },
      { name: "Set", words: true, of: ({ set, index }) => (host.isExcluded(set, index) ? { value: "calibration, excluded", text: "calibration, excluded" } : { value: set === "cal" ? "calibration" : "test", text: set === "cal" ? "calibration" : "test" }) },
      ...(calibrated ? [{ name: `${capital(responseName)}${unit ? ` (${unit})` : ""}`, of: (one) => (isHidden(one) ? { hidden: true } : Number.isFinite(parts[one.set].y[one.index]) ? { value: parts[one.set].y[one.index], text: String(parts[one.set].y[one.index]) } : { value: null }) }] : []),
      ...(cal.groups ? [{ name: `Batch${batches?.name && !/^batch$/i.test(batches.name) ? ` (${batches.name})` : ""}`, words: true, of: (one) => guarded(source, one) ?? { value: parts[one.set].groups[one.index], text: parts[one.set].groups[one.index] } }] : []),
      ...said.columns.filter(({ role }) => role !== "batches" || batches?.byId).map(own),
    ];
  }
  const compare = (words) => (words ? natural : (a, b) => a - b);

  function drawTable() {
    const what = now();
    const rows = host.rows();
    if (!what || !rows || !card.open) return table.replaceChildren(); // (closed, it could keep what is hidden meanwhile)
    const all = ["cal", "test"].flatMap((set) => Array.from(rows[set].ids, (id, index) => ({ id, set, index, row: owner.row(id) }))).sort((a, b) => a.row - b.row);
    const columns = columnsOf(what, rows);
    const by = columns[sort?.at]?.name === sort?.name ? columns[sort?.at] : undefined;
    if (by) {
      // What is hidden comes last, then as in the file: its place says nothing of it.
      const cells = new Map(all.map((one) => [one, by.of(one)]));
      const last = (one) => (cells.get(one).hidden ? 2 : cells.get(one).value === null ? 1 : 0);
      const order = compare(by.words);
      all.sort((a, b) => last(a) - last(b) || (last(a) ? 0 : (sort.down ? -1 : 1) * order(cells.get(a).value, cells.get(b).value)) || a.row - b.row);
    }
    names = columns.map(({ name }) => name);
    first = Math.min(Math.max(0, first), Math.floor((all.length - 1) / PAGE) * PAGE);
    const shown = all.slice(first, first + PAGE);

    const focused = document.activeElement?.closest("#table-samples") ? document.activeElement.dataset : null;
    const head = columns.map((column, k) => {
      const button = element("button", { type: "button", "data-sort": String(k), text: clipped(column.name, 40) });
      const cell = element("th", { scope: "col", class: column.words ? "words" : "", "aria-sort": column === by ? (sort.down ? "descending" : "ascending") : "none" }, [button]);
      if (column === by) button.append(sort.down ? " ▼" : " ▲");
      return cell;
    });
    const body = shown.map((one) => {
      const line = element("tr", { "data-set": one.set, "data-index": String(one.index) });
      columns.forEach((column, k) => {
        const cell = column.of(one);
        const text = cell.hidden ? HIDDEN : cell.value === null ? "–" : cell.text;
        line.append(k ? element("td", { class: column.words ? "words" : "", text }) : element("td", {}, [element("button", { type: "button", class: "row-id", "data-row": one.id, text })]));
      });
      return line;
    });
    table.replaceChildren(element("thead", {}, [element("tr", {}, head)]), element("tbody", {}, body));
    if (focused) [...table.querySelectorAll("button")].find(({ dataset }) => (focused.sort ? dataset.sort === focused.sort : dataset.row === focused.row))?.focus({ preventScroll: true });
    said.textContent = `Tap a header to sort by it, a line to follow its spectrum through the plots.${what.hidden ? " Test results of this file are hidden: a column that can hold some says so for the test samples, which come last when it sorts the table, in the order of the file." : ""}`;
    pages.hidden = all.length <= PAGE;
    count.textContent = `${first + 1}–${first + shown.length} of ${all.length}`;
    back.disabled = first === 0;
    next.disabled = first + PAGE >= all.length;
    selected();
  }
  table.addEventListener("click", (event) => {
    const header = event.target.closest("[data-sort]");
    const line = event.target.closest("tbody tr");
    if (header) {
      const at = Number(header.dataset.sort);
      sort = { at, name: names[at], down: sort?.at === at && sort.name === names[at] && !sort.down };
      first = 0;
      drawTable();
    } else if (line) host.select({ set: line.dataset.set, index: Number(line.dataset.index) });
  });
  /** Mark the sample selected in the page. */
  function selected() {
    const item = host.state().selected;
    for (const line of table.tBodies[0]?.rows ?? []) {
      const on = item?.set === line.dataset.set && item.index === Number(line.dataset.index);
      line.classList.toggle("selected", on);
      line.querySelector("button").setAttribute("aria-pressed", String(on));
    }
  }

  let drawn = "null"; // what might be shown at the last drawing
  function update() {
    try {
      draw();
    } catch (error) {
      // A fault here takes nothing else of the page with it, and leaves no table or legend of before, whose results can be hidden by now.
      for (const node of [table, ...legends]) node.replaceChildren();
      label.hidden = true;
      said.textContent = `The table of the samples could not be drawn: ${error?.message ?? error}.`;
      setTimeout(() => {
        throw error;
      });
    }
  }
  function draw() {
    const what = now();
    if (stateOf(what) !== drawn) {
      drawn = stateOf(what);
      // What was said before of a column that is hidden now: in a tooltip, and in the preview of batches.
      $("tooltip").hidden = true;
      $("tooltip").replaceChildren();
      const given = $("batch-given");
      if (given?.matches("select")) given.dispatchEvent(new Event("change"));
    }
    card.hidden = !what;
    drawChoices(what);
    drawLegends();
    drawTable();
  }
  // Hidden or shown again in another tab: also for a page that slept and got no storage event.
  const follow = () => {
    if (owner && stateOf(now()) !== drawn) whenReleased(host.redraw);
  };
  addEventListener("storage", follow);
  addEventListener("pageshow", follow);
  document.addEventListener("visibilitychange", () => !document.hidden && follow());

  return {
    update,
    selected,
    drawPoints,
    /** The column that gives the colours, null for the reference values. */
    by: () => active()?.header ?? null,
    /** The colour of a sample, null for that of its reference value. */
    colour: (set, index, theme) => {
      const by = active();
      return by && colourOf(by, rowAt(set, index), theme);
    },
    /** What a tooltip says of a sample beside its reference value: [[name, entry]]. */
    tip: ({ set, index }) => {
      const by = active();
      return by ? [[by.header, entryText(by.column, rowAt(set, index)) || NONE]] : [];
    },
  };
}

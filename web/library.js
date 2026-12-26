// The Library: every method of the engine in a drawer over the page, to find
// by what it is for, and a tested example of it for the Script cell.
//
// Its two files are built from docs/library (tools/build_library.mjs, which
// says what each field is). Loaded with the first press on Library: this file,
// the style and the list, then what the entries say. Every text of those files
// is written into the page as text, never as HTML.
//
// The search and the words of an option need no page:
// tools/check_library.mjs runs them under Node.

import { OUTDATED } from "./curation.js";
import { exampleSetup } from "./example-setup.js";
import { outdated, placeOf } from "./page-state.js";
import { whenReleased } from "./press.js";

/** The stages of docs/library, as the page names them. */
export const STAGES = { data: "Data", explore: "Explore", splits: "Splits", preprocess: "Preprocess", select: "Select", model: "Model", compare: "Compare", validate: "Validate", predict: "Predict", studies: "Studies" };

// ---------------------------------------------------------------- search

const ALIKE = { "²": "2", "₂": "2", "’": "'", "–": "-" };
/** Lower case, without accents; "T²" is "t2". */
const plain = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[²₂’–]/g, (sign) => ALIKE[sign]).toLowerCase();
const spaced = (text) => plain(text).split(/[^a-z0-9]+/).join(" ").trim();
/** Words that are looked for as another one. */
const SAME = { "1st": "first", "2nd": "second", removal: "remove", removing: "remove" };
/** The words of a text; also "plsda" for "PLS-DA", and "conformal" for "splitConformal". */
const wordsOf = (text) => [
  ...plain(text).split(/[^a-z0-9]+/),
  ...(plain(text).match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) ?? []).map((word) => word.replaceAll("-", "")),
  ...(text.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? []).map((word) => word.toLowerCase()),
].filter(Boolean);
const SMALL = new Set("a an the of for to in on my is i how do with and or from by".split(" "));
/** "normalisation" and "normalize", "spikes" and "spike", "smoothing" and "smooth" begin alike. */
const stem = (word) => (word.length > 4 ? word.replace(/ies$/, "y").replace(/(i[sz]ation|i[sz]e|i[sz]ed|i[sz]ing)$/, "iz").replace(/([a-z]{4})ing$/, "$1").replace(/([^s])s$/, "$1") : word);
/** One letter wrong, missing, too many, or two of them exchanged. */
function near(a, b) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let k = 0;
  while (k < a.length && a[k] === b[k]) k++;
  const [x, y] = [a.slice(k), b.slice(k)];
  return x.slice(1) === y || y.slice(1) === x || x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** What the kind of a method is called too: "random forest classifier", "autoencoder model". */
const KINDS = { regression: "regressor model", classification: "classifier model", outliers: "model", decomposition: "model", multiway: "model" };
/** Other names of methods that only PATworks has: they count as its name. */
const ALSO = { SVR: "svm support vector machine", SVMDA: "support vector machine", OneClassSVM: "support vector machine", MLP: "neural network deep learning", CNN1D: "neural network deep learning" };
const FEW = 3; // with fewer entries that have every word, those that have some of them are given too
const CLOSEST = 12; // how many of these
/**
 * A search through library-list.json: query -> { found, more, loose, close, elsewhere },
 * the entries and the rows of what else PATworks has that have every word, the
 * best first; all of them, in their own order, without a word to look for.
 * `loose`: nothing matched as it was typed, and these are close to it.
 * `close`: where none or few have every word, entries that have some, the
 * closest first. `elsewhere`: no entry has every word, but a row of `more` is
 * called so, also with its kind ("gaussian process", "gaussian process regression"),
 * and no entry is ("CLS regression"): that is the answer, before what is `close`.
 */
export function searchOf({ e, rest }) {
  // (What counts most comes first: the names and the title, the search words, the sentence. Of a method that there are two of, "RandomForest regression", the kind counts as a search word: "regression" shows PLS before it.)
  const entries = e.map((item) => {
    const [name, ...kind] = item.n.split(" ");
    return { item, names: [item.n, item.j ?? "", item.t].map(spaced), parts: [[4, wordsOf(`${name.replaceAll("+", " ")} ${item.j ?? ""} ${item.t}`)], [2, wordsOf(`${kind.join(" ")} ${item.q}`)], [1, wordsOf(item.p)]], phrases: [item.t, ...item.q.split(",")].map(spaced).join(" | ") };
  });
  const others = rest.map((item) => {
    const [name, kind, note] = [item.n, `${item.m} ${KINDS[item.m] ?? ""}`, (item.r ?? "").replace(/\S+\.(?:html|js)#\S+/g, "")].map(wordsOf);
    return { item, names: [spaced(item.n)], kind, parts: [[4, [...name, ...wordsOf(ALSO[item.n] ?? "")]], [1, [...kind, ...note]]], phrases: "" };
  });
  const match = (words, word, loose) => {
    const start = stem(word);
    let best = 0;
    for (const other of words) {
      if (other === word || stem(other) === start) return 3;
      if (other.startsWith(start)) best = Math.max(best, (2 * start.length) / other.length + 0.2);
      else if (loose && near(word, other)) best = Math.max(best, 0.6);
    }
    return best;
  };
  /** What a word counts for in an entry: 0 where it is not found. */
  const scoreOf = (one, word, loose) => Math.max(...one.parts.map(([weight, its]) => weight * match(its, word, loose)));
  /** Is a row of what else PATworks has called so? One word at least is of its name, the others of its name or its kind; its note does not count. */
  const isCalled = ({ parts: [[, name]], kind }, words, loose) => words.some((word) => match(name, word, loose)) && words.every((word) => match(name, word, loose) || match(kind, word, loose));
  /** Is a method here called exactly so, but for the words of its kind ("CLS regression"), and none of what else PATworks has ("plot design space")? */
  const isHere = (words) => {
    const own = words.filter((word) => !others.some(({ kind }) => match(kind, word, false)));
    if (!own.length) return false;
    if (!entries.some(({ names }) => names.includes(own.join(" ")))) return false;
    // (All of its name is typed, or all that is typed is of its name.)
    const pieces = ({ item }) => (item.n.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? []).map((piece) => piece.toLowerCase());
    const whole = (its) => own.every((word) => its.includes(word)) && its.every((piece) => words.includes(piece));
    return !others.some((one) => whole(pieces(one)) || words.every((word) => match(one.parts[0][1], word, false)));
  };
  const among = (all, words, loose) =>
    all
      .flatMap((one, k) => {
        const scores = words.map((word) => scoreOf(one, word, loose));
        if (!scores.every(Boolean)) return []; // (every word must match)
        const more = one.names.includes(words.join(" ")) ? 10 : words.length > 1 && one.phrases.includes(words.join(" ")) ? 4 : 0; // (it is called so; it says so)
        return [{ item: one.item, k, called: Boolean(one.kind) && isCalled(one, words, loose), score: scores.reduce((sum, score) => sum + score, more) }];
      })
      // (First what is called so; of two that match alike, what has a control on the page.)
      .sort((a, b) => b.called - a.called || b.score - a.score || Boolean(b.item.at) - Boolean(a.item.at) || a.k - b.k);
  /** The entries that have some of the words, without those `found`: the most words first; a word that few entries have counts for more, one that is only near another for less. */
  const closeTo = (words, found) => {
    const table = words.map((word) => {
      const [exact, near] = [false, true].map((loose) => entries.map((one) => scoreOf(one, word, loose)));
      const known = exact.some(Boolean);
      const scores = known ? exact : near;
      const rare = Math.log(1 + entries.length / Math.max(1, scores.filter(Boolean).length)) * (known ? 1 : 0.5);
      return { known, scores: scores.map((score) => score * rare) };
    });
    return entries
      .map(({ item }, k) => ({ item, k, has: table.filter(({ known, scores }) => known && scores[k]).length, score: table.reduce((sum, { scores }) => sum + scores[k], 0) }))
      .filter(({ item, score }) => score && !found.includes(item))
      .sort((a, b) => b.has - a.has || b.score - a.score || a.k - b.k)
      .slice(0, CLOSEST)
      .map(({ item }) => item);
  };
  return (query) => {
    const typed = [...new Set(plain(query).split(/[^a-z0-9]+/).filter(Boolean).map((word) => SAME[word] ?? word))];
    const words = typed.some((word) => !SMALL.has(word)) ? typed.filter((word) => !SMALL.has(word)) : typed;
    if (!words.length) return { found: e, more: rest, loose: false, close: [], elsewhere: false };
    const tried = (loose) => {
      const [found, more] = [entries, others].map((all) => among(all, words, loose));
      return { found: found.map(({ item }) => item), more: more.map(({ item }) => item), loose, elsewhere: !found.length && more.some(({ called }) => called) && !isHere(words) };
    };
    let all = tried(false);
    if (!all.found.length && !all.more.length) all = tried(true);
    return { ...all, close: words.length > 1 && all.found.length < FEW ? closeTo(words, all.found) : [] };
  };
}

// ---------------------------------------------------------------- words

const LEVELS = { patworks: "Checked against numbers stored in PATworks' own tests (MATLAB was not run here).", independent: "Checked against an independent calculation." };
/** How a method was checked, from the levels of its evidence. */
const checked = ({ ev = [], by = [] }) => (ev.length ? [...ev.map((level) => LEVELS[level]), ...(by.length ? [`Checked by its properties: ${by.join("; ")}.`] : [])].filter(Boolean).join(" ") : "Not tested against anything but itself.");

/** A value as a script writes it. */
const valueText = (value) => (value?.count ? `${value.count} values from ${value.from} to ${value.to}` : Array.isArray(value) ? `[${value.map(valueText).join(", ")}]` : JSON.stringify(value));
/** An option's name, default and limits, and what it does, as [name, facts, text]. */
export function optionText({ n, h, u, s, d, req, c, k, low, only }) {
  const facts = [
    req ? "must be given" : d !== undefined ? `default ${valueText(d)}` : "",
    c ? `one of ${c.map(valueText).join(", ")}` : "",
    k === "flag" ? "true or false" : k === "whole" ? "a whole number" : "",
    low ? (low[1] ? `above ${low[0]}` : `${low[0]} or more`) : "",
    only ? `only with ${only[0]}: ${valueText(only[1])}` : "",
  ];
  return [n, facts.filter(Boolean).join("; "), `${h ? `${h}${u ? ` (${u})` : ""}.` : ""}${s ? ` Start with: ${s}.` : ""}`.trim()];
}

/** What PATworks has and this page has not, or only as a plot: the words for its status. */
const STATUS = {
  excluded: "In PATworks, but not offered in the browser",
  "waiting for a real need": "In PATworks; to be ported when a study asks for it",
  "page view": "A plot of PATworks; this page shows it",
  "page view in part": "A plot of PATworks; this page shows some of it",
  "no page view yet": "A plot of PATworks; this page does not draw it yet",
};
/** "planned, wave 13" -> "Planned: wave 13". */
export const statusText = (status) => STATUS[status] ?? status.replace(/^planned, /, "Planned: ");

/** `pw.snv()`, or what a method of a fitted pipeline is called on. */
const inScript = (name) => (name.startsWith("FittedPipeline.") ? `${name.slice(15)}() of a fitted pipeline` : `pw.${name}${/^[A-Z]/.test(name) ? "" : "()"}`);

// ---------------------------------------------------------------- the drawer

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.filter((child) => child !== null && child !== ""));
  return element;
};
const button = (text, press, props = {}) => {
  const element = make("button", { type: "button", ...props }, text);
  element.addEventListener("click", press);
  return element;
};
/** What the page calls the place of an id: a button by its text, else the card, tile or control it is in by its title. */
function titleOf(id) {
  if (id === "batch-card") return "Batches in training and held out"; // (both are filled when they are first shown)
  if (id.startsWith("recipe-") && id !== "recipe-open") return "Recipe";
  const element = $(id);
  const title = element?.labels?.length ? element.labels[0] : element?.matches("button") ? element : element?.closest("section, details, fieldset, .card, .tile, .field")?.querySelector("h2, h3, summary, legend, .tile-label, label");
  // (Of a label that holds its control the words only; of a panel the title without what stands beside it.)
  const words = title?.matches("label") ? [...title.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.data).join("") : (title?.querySelector(".checks-title") ?? title)?.textContent;
  return words?.trim().replace(/, \d.*/, "");
}
/** The notes of docs/PORTING.md point to places by file and id: here in the words of the page. */
const inWords = (note) =>
  note
    .replace(/ \(plot\.js#\w+\)/g, "")
    .replace(/plot\.js#\w+/g, "its own charts")
    .replace(/(index|monitor)\.html#([\w-]+)/g, (_, page, id) => {
      const title = page === "monitor" ? "" : titleOf(id);
      return page === "monitor" ? "the Monitoring page" : title ? `“${title}”` : "the page";
    })
    .replace(/(“[^”]+”|the Monitoring page|the page)(?:(?:, | and )\1)+/g, "$1")
    .replace(/ \(the page\)/g, "");

// ---------------------------------------------------------------- the place on the page

/**
 * Where on the page an entry leads, as { box, control, note, why }: the part to show, what in it gets the keyboard, a word
 * about it, and why it cannot be shown now (then there is no box). In either view, whatever is on screen: that a stage or a
 * closed panel hides it is no reason.
 */
function placeOnPage({ n, at }) {
  let element = $(at);
  let note = "";
  const instead = (id, text) => ([element, note] = [$(id), text]);
  if (at === "recipe-card" && element.hidden) instead("recipe-open", "Its card comes with a recipe: here you open one.");
  else if (at === "batch-controls" && element.hidden) {
    if ($("batch-offer").hidden) return { why: "The beer study has no batches. With spectra of your own you set them here." };
    instead("batch-offer", "This study has no batches yet: here you set them.");
  } else if (at === "transfer-interpolate" && element.closest("[hidden]")) instead("transfer-open", "The choice comes once the second instrument's spectra are open, if their axis is another one.");
  else if (n === "PLSDA" && ![...element.options].some(({ value }) => value === "plsda")) instead("class-source", "First choose the classes here: PLS-DA then comes into the list of models.");
  else if (n === "VIPSelector") note = "Slide along the curve to read the VIP of a PLS model. All values are in the export “Coefficients and VIP”.";
  else if (at === "study-beer" && element.hidden) return { why: "The beer study is on screen. The button is there while another one is." };

  const classes = $("app").classList.contains("class-mode");
  if (classes && element.closest("[data-regression]")) return { why: "This is of PLS and PCR models, and a model of classes is on screen." };
  if (!classes && element.closest("[data-classes]")) return { why: `This comes with a model of classes. Choose the classes under ${placeOf("Classes")}.` };
  // (A card with nothing to show for the model of a recipe says why.)
  const empty = element.closest(".no-view");
  if (empty) return { why: (empty.querySelector(".no-view-why p") ?? empty.querySelector(".hint")).textContent };

  // A file button is the label of its field; a plot, a tile or a control is shown with what says its name.
  const file = element.matches("input[type=file]");
  const box = file ? element.labels[0] : element.matches("button, section, details, fieldset") ? element : element.closest("label, fieldset, .tile, section");
  // (Not a field to type in: a tablet would open its keyboard over it.)
  const control = file || element.matches("button, select:enabled, input[type=checkbox]") ? element : box.matches("details") ? box.querySelector("summary") : box;
  return { box, control, note };
}

/** Is an element shown in this stage? */
function inStage(element, stage) {
  const part = element.closest("[data-stages]");
  return !part || (part.dataset.stages.split(" ").includes(stage) && inStage(part.parentElement, stage));
}

let unmark = () => {}; // takes the outline away
/** Show the place of an entry, with its stage first if another one is on screen, and outline it for two seconds. */
function showOnPage(host, entry) {
  const { box, control } = placeOnPage(entry);
  const root = document.documentElement.dataset;
  const its = entry.s === "studies" ? "transfer" : entry.s;
  const opens = box.id === "split-card" && box.hidden && root.view !== "stages"; // (it is filled a moment later, and longer then)
  if (opens) $("split-toggle").click();
  const land = () => {
    for (let part = box; part; part = part.parentElement.closest("details")) if (part.matches("details")) part.open = true;
    if (!control.matches("button, input, select, summary")) control.tabIndex = -1;
    unmark();
    box.classList.add("shown-place");
    const timer = setTimeout(() => unmark(), 2000);
    unmark = () => {
      clearTimeout(timer);
      box.classList.remove("shown-place");
    };
    if (root.view === "stages") host.bringUp(box);
    else {
      const { top, bottom } = box.getBoundingClientRect();
      if (opens || top < 0 || bottom > innerHeight) box.scrollIntoView();
    }
    control.focus({ preventScroll: true });
  };
  if (root.view === "stages" && !inStage(box, root.stage) && inStage(box, its)) host.goTo(its, land);
  else land();
}

// ---------------------------------------------------------------- the drawer's files

let loading = null; // the style and the list
let list = null; // { e, rest }
let details = null; // { name: what its entry says }
let box = null; // the drawer, once made

async function json(asked) {
  const response = await asked;
  if (!response.ok) throw new Error(`${response.url}: HTTP ${response.status}`);
  return response.json();
}
let detailsLoading = null;
/** The larger file: asked for when the list is on screen, and again by an entry where that failed. */
const loadDetails = () =>
  (detailsLoading ??= json(fetch("library-data.json")).then(
    ({ e }) => (details = e),
    () => (detailsLoading = null),
  ));

function loadStyle() {
  const link = make("link", { rel: "stylesheet", href: new URL("./library.css", import.meta.url).href });
  return new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      reject(new Error("library.css did not load"));
    };
    document.head.append(link);
  });
}

/**
 * Open the drawer: at an entry (`id`, its name in PATworks), at the methods of
 * a `stage`, or where it was. `host`, what the page does: screen(): what
 * exampleSetup asks of it, null without a model; putScript(text, said),
 * bringUp(element or id), goTo(stage, then), testHidden(). Rejects when its
 * files cannot be loaded. `from`: the button that gets the keyboard back.
 */
export async function open(host, { stage, id } = {}, from = null) {
  loading ??= Promise.all([json(fetch("library-list.json")), loadStyle()]).catch((error) => {
    loading = null;
    throw error;
  });
  [list] = await loading;
  await new Promise((resolve) => whenReleased(resolve)); // (it comes later than the press that asked for it: not under the next one)
  if (document.querySelector("dialog[open]")) return; // (it is open, or the page has asked something meanwhile)
  box ??= attach(host);
  box.show({ stage, id, from });
  loadDetails();
}

function attach(host) {
  const search = searchOf(list);
  const byName = new Map(list.e.map((entry) => [entry.n, entry]));
  const dialog = make("dialog", { id: "library", tabIndex: -1 });
  dialog.setAttribute("aria-label", "Library");
  let returnTo = null;
  const close = () => dialog.close();
  const closer = () => button("Close", close);

  // The list.
  const input = make("input", { type: "search", placeholder: "Search the Library", enterKeyHint: "search", autocomplete: "off", autocapitalize: "off", spellcheck: false });
  input.setAttribute("aria-label", "Search the Library: what to remove, find or test, or a name");
  input.setAttribute("autocorrect", "off");
  const chips = make("div", { className: "chips" });
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Stage");
  const count = make("p", { className: "count" });
  count.setAttribute("role", "status");
  const rows = make("div", { className: "rows" });
  const found = make("div", { className: "body" }, count, rows);
  const listView = make("div", { className: "view" }, make("div", { className: "top" }, make("div", { className: "bar" }, input, closer()), chips), found);
  // An entry.
  const said = make("div", { className: "body" });
  const foot = make("div", { className: "foot" });
  const entryView = make("div", { className: "view", hidden: true }, make("div", { className: "top" }, make("div", { className: "bar" }, button("Back to the list", () => showList()), closer())), said, foot);
  dialog.append(listView, entryView);
  document.body.append(dialog);

  let filter = "";
  const choices = new Map([["", "All"], ...Object.entries(STAGES)].map(([key, name]) => [key, button(name, () => choose(key))]));
  chips.append(...choices.values());
  function choose(stage) {
    filter = stage;
    for (const [key, choice] of choices) choice.setAttribute("aria-pressed", String(key === stage));
    drawList();
    // (Into view in its own row: scrollIntoView would also move the page.)
    const its = choices.get(stage);
    if (its.offsetLeft < chips.scrollLeft || its.offsetLeft + its.offsetWidth > chips.scrollLeft + chips.clientWidth) chips.scrollLeft = its.offsetLeft - 40;
  }

  const methods = (n) => `${n} method${n === 1 ? "" : "s"}`;
  function drawList() {
    const query = input.value.trim();
    const all = search(query);
    const staged = (entries) => (filter ? entries.filter((entry) => entry.s === filter) : entries);
    const [here, close] = [staged(all.found), staged(all.close)];
    const others = here.length || close.length || all.elsewhere ? 0 : all.found.length || all.close.length; // (in another stage)
    count.textContent = here.length
      ? `${all.loose ? `Nothing found for “${query}” as it is written. Close to it: ` : ""}${methods(here.length)}${filter ? ` in ${STAGES[filter]}` : ""}`
      : others
        ? `Nothing found for “${query}” in ${STAGES[filter]}, but ${methods(others)} in other stages.`
        : close.length && !all.elsewhere
          ? `No method${filter ? ` in ${STAGES[filter]}` : ""} has every word of “${query}”. These have some of them:`
          : all.more.length
            ? `No method here is found for “${query}”, but PATworks has:`
            : `Nothing found for “${query}”. Try the name in PATworks, or what you want to remove, find or test.`;
    const more = filter && all.found.length ? [] : all.more; // (these have no stage)
    const rowOf = (entry) => {
      const row = button("", () => showEntry(entry.n), { className: "item", name: entry.n });
      row.append(make("b", {}, entry.t), make("i", {}, entry.at ? "on the page" : "script"), make("span", {}, entry.p));
      return row;
    };
    const beyond = more.length
      ? [
          make(
            "details",
            { open: !all.found.length },
            make("summary", {}, `More of PATworks: not here, or as a plot (${more.length})`),
            make("dl", {}, ...more.flatMap(({ n, s, r }) => [make("dt", {}, n), make("dd", {}, `${statusText(s)}${r ? `: ${inWords(r)}` : ""}${/[.]$/.test(r ?? "") ? "" : "."}`)])),
          ),
        ]
      : [];
    const before = here.length ? "Others with some of these words:" : all.elsewhere ? "Methods here with some of these words:" : ""; // (of those in `close`)
    const listed = [
      ...(all.elsewhere ? beyond : []),
      ...(others ? [button("Show them", () => choose(""), { className: "others" })] : []),
      ...here.map(rowOf),
      ...(before && close.length ? [make("p", { className: "count close" }, before)] : []),
      ...close.map(rowOf),
      ...(all.elsewhere ? [] : beyond),
    ];
    rows.replaceChildren(...listed);
    found.scrollTop = 0;
  }
  input.addEventListener("input", drawList);
  // "Search" on the keyboard of a tablet puts it away: the results are then on the whole screen.
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    (rows.querySelector("button, summary") ?? dialog).focus({ preventScroll: true });
  });

  let listAt = 0; // how far down the list was
  let shown = null; // the entry on screen
  found.addEventListener("scroll", () => dialog.open && !listView.hidden && (listAt = found.scrollTop), { passive: true });
  function showList() {
    const from = shown;
    shown = null;
    entryView.hidden = true;
    listView.hidden = false;
    found.scrollTop = listAt;
    ([...rows.children].find((row) => row.name === from) ?? dialog).focus({ preventScroll: true });
  }

  /** Its example as a script on what is on screen now. */
  const setup = (name) => exampleSetup({ ...byName.get(name), ...details[name] }, host.screen());
  function showEntry(name) {
    if (!listView.hidden) listAt = found.scrollTop;
    shown = name;
    const title = make("h2", { tabIndex: -1 }, byName.get(name).t);
    said.replaceChildren(title, make("p", {}, byName.get(name).p));
    foot.replaceChildren(...placeButton(byName.get(name)));
    foot.hidden = !foot.childElementCount;
    listView.hidden = true;
    entryView.hidden = false;
    said.scrollTop = 0;
    title.focus({ preventScroll: true });
    if (details) return drawEntry(name);
    const wait = make("p", { className: "hint" }, "Loading…");
    said.append(wait);
    loadDetails().then(() =>
      whenReleased(() => {
        if (shown !== name || !wait.isConnected) return;
        if (!details) return void (wait.textContent = "The rest of this entry could not be loaded. Check the connection, go back to the list and open it again.");
        wait.remove();
        drawEntry(name);
      }),
    );
  }
  /** The line over the buttons of an entry: they stay where they are whatever it says. */
  function statusLine() {
    const line = make("p", { className: "code-status" });
    line.setAttribute("role", "status");
    return line;
  }
  /** What leads to the place of an entry on the page, with a word about it or the reason why it cannot be shown; nothing without a place. */
  function placeButton(entry) {
    if (!entry.at) return [];
    const word = statusLine();
    if (entry.at.startsWith("monitor.html")) {
      word.textContent = "What you have not saved here can be lost when you leave this page.";
      return [make("a", { className: "button primary", href: entry.at }, "Show it in Monitoring"), word];
    }
    const say = () => {
      const { why = "", note = "" } = placeOnPage(entry);
      show.disabled = Boolean(why);
      word.textContent = why || note;
      return !why;
    };
    const show = button("Show it on the page", () => {
      if (!say()) return; // (another model came on screen since the entry was opened)
      returnTo = null;
      close();
      showOnPage(host, entry);
    }, { className: "primary" });
    say();
    return [show, word];
  }
  function drawEntry(name) {
    const entry = byName.get(name);
    const more = details[name];
    const { code = "", why } = setup(name);
    const part = (heading, ...content) => [make("h3", {}, heading), ...content];
    const options = more.o ?? [];
    const parts = [
      ...(why ? [make("p", { className: "note" }, why)] : []),
      ...(code && host.testHidden() ? [make("p", { className: "note" }, "Test results are hidden. This example does not use them, but every script run while blind is written in the log.")] : []),
      ...(more.sec ? [make("p", { className: "note" }, `Takes long on large studies: ${more.sec} s for 786 spectra of 2729 points, on the computer it was tried on.`)] : []),
      ...(more.w ? part("Use it when", make("p", {}, more.w)) : []),
      ...(more.x ? part("Not when", make("p", {}, more.x)) : []),
      ...part(
        "Names",
        make("p", {}, `${entry.here ? "Only here, not in PATworks." : `In PATworks: ${entry.n.replaceAll("+", ", ")}.`} ${entry.j ? `In a script: ${inScript(entry.j)}.` : "Not in a script: the page does it."}${entry.at ? ` ${entry.at.startsWith("monitor.html") ? "It is on the Monitoring page." : `On the page: “${titleOf(entry.at)}”.`}` : ""}`),
        more.miss ? make("p", {}, `Not here, or not as in PATworks: ${inWords(more.miss)}.`) : "",
      ),
      ...(more.w ? part("How it was checked", make("p", {}, checked(more))) : []),
      ...(options.length
        ? [make("details", {}, make("summary", {}, options.length === 1 ? "1 option" : `${options.length} options`), make("dl", {}, ...options.map(optionText).flatMap(([option, facts, text]) => [make("dt", {}, make("code", {}, option), facts ? ` ${facts}` : ""), make("dd", {}, text)])))]
        : []),
      ...(code ? part("The script", make("pre", {}, make("code", {}, code))) : []),
      ...(more.see ? part("Compare with", make("div", { className: "see" }, ...more.see.map((other) => button(byName.get(other).t, () => showEntry(other))))) : []),
    ];
    said.append(...parts);
    if (!code) return;
    const word = foot.querySelector("p") ?? statusLine();
    foot.append(
      button("Put in Script", () => {
        if (outdated) return void (word.textContent = `Not done: ${OUTDATED}`);
        const { code: now } = setup(name); // (a fit may have ended since the entry was opened)
        returnTo = null;
        close();
        // The cell first, in stages with its stage: the browser's undo knows only what was written into a field on screen.
        const { view, stage } = document.documentElement.dataset;
        const land = () => {
          host.putScript(now, "The example is in the Script cell. Press Run to run it.");
          // Run on top, so that what it says and prints under the cell is in sight when it is pressed.
          host.bringUp("script-run");
          $("script-run").scrollIntoView();
        };
        if (view === "stages" && stage !== "code") host.goTo("code", land);
        else land();
      }, { className: entry.at ? "" : "primary" }),
      button("Copy", async () => {
        try {
          await navigator.clipboard.writeText(setup(name).code);
          word.textContent = "Copied.";
        } catch {
          word.textContent = "Copying is blocked here: select the script above and copy it by hand.";
        }
      }),
      word,
    );
    foot.hidden = false;
  }

  // A press outside closes it: one that began there, not the end of a selection.
  let began = false;
  const outside = ({ target, clientX }) => target === dialog && clientX < dialog.getBoundingClientRect().left;
  dialog.addEventListener("pointerdown", (event) => (began = outside(event)));
  dialog.addEventListener("click", (event) => began && outside(event) && close());
  dialog.addEventListener("close", () => {
    dialog.style.cssText = "";
    returnTo?.focus({ preventScroll: true }); // (not every browser gives a button the keyboard when it is pressed)
  });

  // Back, as a swipe from the edge, brings another stage on screen: the drawer goes with the one it was opened over.
  for (const change of ["popstate", "hashchange"]) addEventListener(change, () => whenReleased(close));

  // The keyboard of a tablet lies over the page, and only visualViewport knows: the drawer ends above it, so that the last
  // result can be scrolled to. (With the page enlarged by two fingers it stays as it is.)
  const fit = () =>
    whenReleased(() => {
      if (!dialog.open) return;
      const { height, offsetTop, scale } = visualViewport;
      dialog.style.cssText = scale > 1.01 || (height > innerHeight - 1 && offsetTop < 1) ? "" : `top: ${offsetTop}px; bottom: auto; height: ${height}px;`;
    });
  for (const change of ["resize", "scroll"]) globalThis.visualViewport?.addEventListener(change, fit);

  choose("");
  return {
    show({ stage, id, from }) {
      returnTo = from;
      input.readOnly = true; // (a dialog gives the keyboard to its first field: a tablet would open its own over the list)
      dialog.showModal();
      dialog.focus({ preventScroll: true });
      input.readOnly = false;
      if (stage in STAGES) {
        input.value = "";
        choose(stage);
      }
      if (byName.has(id)) showEntry(id);
      else if (stage in STAGES && !entryView.hidden) showList();
      else if (shown) showEntry(shown); // (the script is of what is on screen now)
      else {
        found.scrollTop = listAt;
        if (matchMedia("(hover: hover) and (pointer: fine)").matches) input.focus({ preventScroll: true });
      }
      fit();
    },
  };
}

// The page in stages: one step of the work at a time, of the same cards. What
// each stage shows is written in index.html (data-stages) and stages.css; here
// are the list of the stages, the way from one to another, and what has to
// happen when one comes on screen. Loaded only when the stages are used.
//
// The address alone says what is on screen: #stage=model is a stage, no
// #stage= is the page as one. So links, Back, Forward and a reload need no
// record of their own. (boot.js knows the names too: it sets the stage before
// anything is drawn. tools/check_stages.mjs holds the two lists together.)
//
// A stage never changes while a control is pressed (press.js), and a field
// typed in is left first, so that its value counts.

import { placedText } from "./page-state.js";
import { whenReleased } from "./press.js";

/** Every stage: its group in the list (none: not in the list), its number there, its name (in the list: a shorter one), and the question it answers. */
export const STAGES = [
  { id: "data", group: "Data", number: 1, name: "Data", asks: "Did the right scans arrive, and what is left out?" },
  { id: "explore", group: "Data", number: 2, name: "Explore", asks: "Which samples or regions look odd?" },
  { id: "splits", group: "Build", number: 3, name: "Splits", asks: "What is genuinely independent?" },
  { id: "preprocess", group: "Build", number: 4, name: "Preprocess", asks: "What did each step change?" },
  { id: "select", group: "Build", number: 5, name: "Select", asks: "Which wavelengths matter, and how stably?" },
  { id: "model", group: "Build", number: 6, name: "Model", asks: "Which model, how complex, and where does it fail?" },
  { id: "compare", group: "Build", number: 7, name: "Compare", asks: "Does another recipe do better on the same folds?" },
  { id: "validate", group: "Judge", number: 8, name: "Validate", asks: "Is the locked model good enough?" },
  { id: "predict", group: "Use", number: 9, name: "Predict and monitor", short: "Predict", asks: "Which new predictions can I trust?" },
  { id: "transfer", group: "Studies", number: null, name: "Transfer", asks: "Will the model work on another instrument?" },
  { id: "code", group: null, number: null, name: "Code", asks: "How is this analysis written as a script?" },
];
const GROUPS = [...new Set(STAGES.map((stage) => stage.group).filter(Boolean))];

/** The stage an address names: "#stage=model"; "data" for a name that is none, and null for an address without a stage. */
export function stageOf(hash) {
  if (!hash.startsWith("#stage=")) return null;
  const name = hash.slice(7);
  return STAGES.some((stage) => stage.id === name) ? name : "data";
}

/** The stages that have nothing to show for this kind of model: they leave the list, and the numbers of the others stay. */
export const emptyStages = ({ classes }) => (classes ? ["compare", "transfer"] : []);

const MARKS = { none: "○", done: "✓", old: "!", skipped: "–", waits: "…" };
const SPOKEN = { none: "", done: "done", old: "out of date", skipped: "skipped", waits: "" };

/**
 * What the list says of each stage: { stage: { state, text } }, from what the page and its cards say.
 * `facts`: spectra, excluded (how many), notFitted (the last change of the settings was not), model ("PLS, 7 LV"; "" before the
 * first), design, chain ("" for raw spectra), window ("" for all variables), intervals, comparison and transfer ("", "running",
 * "done" or "old"), splitWaits (a split is previewed and not applied), test ("none", "hidden" or "shown"), lock ("", "this",
 * "other", or "earlier": the log no longer says which model).
 */
export function stageStatus(facts) {
  const none = (text) => ({ state: "none", text });
  const done = (text) => ({ state: "done", text });
  const old = (text) => ({ state: "old", text });
  const skipped = (text) => ({ state: "skipped", text });
  const waits = (text) => ({ state: "waits", text });
  // Any of these three may be why the last change was not fitted: the page does not know which.
  const fitted = (what) => (facts.notFitted ? old("Not fitted") : facts.model ? what : none(""));
  const run = (what, text) => ({ running: waits("Running…"), done: done(text), old: old("Out of date") })[what] ?? null;
  return {
    data: facts.spectra ? done(`${facts.spectra} spectra${facts.excluded ? `, ${facts.excluded} out` : ""}`) : none(""),
    explore: none("Optional"), // (having looked is no result)
    splits: facts.splitWaits ? waits("A split to apply") : fitted(done(facts.design)),
    preprocess: fitted(facts.chain ? done(facts.chain) : skipped("Raw spectra")),
    // (That intervals were compared is not a choice of them: the window is.)
    select: (facts.intervals !== "done" && run(facts.intervals)) || (facts.window ? done(facts.window) : skipped("All variables")),
    model: fitted(done(facts.model)),
    compare: run(facts.comparison, "Compared") ?? none("Optional"),
    validate:
      facts.test === "none" ? none("No test set")
      : facts.test === "hidden" ? none("Test set hidden")
      : ({ this: done("Locked"), other: old("Another was locked"), earlier: none("Locked earlier") })[facts.lock] ?? none("Not locked"),
    predict: none("On its own page"),
    transfer: run(facts.transfer, "Transferred") ?? none("Optional"),
  };
}
/** "8 Validate: Locked, done": the mark is never alone. */
export function spokenStatus(name, { state, text }) {
  const mark = SPOKEN[state];
  return `${name}: ${[text, mark && text.toLowerCase() !== mark ? mark : ""].filter(Boolean).join(", ") || "not started"}`;
}

/** A stage as the list names it: "9 Predict". (Messages that send to a card name it so: placeOf in page-state.js.) */
export const listName = ({ number, name, short = name }) => (number ? `${number} ${short}` : short);

const PAGE = "page"; // what is on screen without a stage
// The panels that are what a stage is for; closed ones are opened with it, and closed again with the last stage. (The titles
// of the first two do not show in stages: the stage says the same.)
const PANELS = { select: "checks-panel", compare: "checks-panel", validate: "checks-panel", transfer: "transfer-panel", code: "code-panel" };

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
};

/**
 * Show the page in stages, as the address says from now on.
 * `host`, what the page does: classes(): is a classifier on screen; showSplit(open): open or close the Calibration and test
 * card, and whether it was not so already; entered(stage): it is on screen now; facts(): for stageStatus and the bar; followed():
 * the stages where what the message on screen can ask for was done since it was written; saidLoading(): it was written while this
 * was loading. `late`: loaded from one page, not with the page.
 */
export function attachStages(host, late) {
  const root = document.documentElement;
  const side = document.querySelector(".side");

  // The list: links, so that each works as links do. In portrait the groups are a row over the stages of one of them.
  const links = new Map();
  const tabs = new Map();
  const lists = new Map();
  for (const group of GROUPS) {
    const items = STAGES.filter((stage) => stage.group === group).map((stage) => {
      const link = make("a", { href: `#stage=${stage.id}` }, make("b", {}, listName(stage)), make("span", { className: "stage-says" }), make("i", { className: "stage-mark" }));
      links.set(stage.id, link);
      return make("li", {}, link);
    });
    lists.set(group, make("div", { className: "stage-group" }, make("h2", {}, group), make("ul", {}, ...items)));
    tabs.set(group, make("a", {}, group, make("i", { className: "stage-mark" })));
  }
  links.set("code", $("open-code"));
  const nav = make("nav", { id: "stage-nav" }, make("div", { className: "stage-groups" }, ...tabs.values()), ...lists.values());
  nav.setAttribute("aria-label", "Stages");
  const title = make("h2", { id: "stage-title", tabIndex: -1 });
  const asks = make("p", { id: "stage-asks" });
  // In one page the button of the Calibration and test card says in red that a split was chosen after test results were seen (or
  // again, or after several previews). Here its words stand under the title, in every stage, when there is something in red.
  const roles = make("p", { id: "stage-roles", hidden: true });
  document.querySelector(".masthead").after(nav, make("div", { id: "stage-head" }, title, asks, roles));
  // The header is the name and the buttons: the lines about the study, the engine and the offline copy stand at the end of Data.
  const about = make("div", { id: "stage-about" });
  about.dataset.stages = "data";
  $("footer").before(about);
  // The bar: the model on screen, whatever the stage.
  const bar = make("section", { id: "model-bar" });
  bar.setAttribute("aria-label", "The model on screen");
  const values = [0, 1, 2, 3].map(() => {
    const [name, value] = [make("span", { className: "bar-name" }), make("b", { className: "bar-value" })];
    bar.append(make("p", {}, name, value));
    return { name, value };
  });
  const says = make("p", { id: "bar-says" });
  const toMessage = make("button", { id: "bar-message", type: "button", hidden: true });
  const lock = make("button", { id: "bar-lock", type: "button", hidden: true }, "Lock…");
  bar.append(make("div", { id: "bar-words" }, says, toMessage), make("div", { id: "bar-end" }, lock));
  document.querySelector("main").after(bar);
  // The line that says what became of a file or a press stands over the page, just above the bar, so that it moves nothing: from
  // the moment it is written until the next one, its Close, or another stage; if it names a stage, until that one was on screen.
  const message = $("file-status");
  const close = make("button", { id: "status-close", type: "button" }, "×");
  close.setAttribute("aria-label", "Close the message");
  message.after(close);
  const lines = [$("lede").parentElement, $("engine"), $("offline-status")].map((line) => ({ line, place: document.createComment("") }));

  // The header is as high as its buttons need; what stands beside the page begins under it.
  new ResizeObserver(([{ target }]) => root.style.setProperty("--head", `${target.offsetHeight}px`)).observe(document.querySelector(".masthead"));
  // (Upright the list stays on top, and is higher where its stages take two rows: what the browser scrolls to stops under it.)
  // Only then: on its side the list reaches from the header to the bar, and would change again in the frame that measured the header.
  const [listSize, upright] = [new ResizeObserver(() => root.style.setProperty("--list", `${nav.offsetHeight}px`)), matchMedia("(max-width: 900px)")];
  const measured = () => (upright.matches ? listSize.observe(nav) : listSize.disconnect());
  upright.addEventListener("change", measured);
  measured();

  // The way back to one page: the same address without a stage. (With a key held it is a link like others: a new tab.)
  const [toStages, toPage] = [$("view-stages"), $("view-page")];
  toPage.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    history.pushState(null, "", location.pathname + location.search);
    follow(() => toStages.focus({ preventScroll: true }));
  });

  let now = root.dataset.view === "stages" ? null : PAGE; // what is on screen (null: a stage that boot.js set, still without its list)
  let wanted = now; // what the address asked for last
  let empty = []; // the stages without anything to show
  let group = GROUPS[0]; // in portrait: whose stages are listed
  const lastOf = new Map(); // the stage of each group that was on screen last: where its tab leads
  const openedHere = new Set(); // panels opened with a stage
  let toldAt = 0; // when the message came
  let sends = new Set(); // the stages it names that were not on screen since
  let told = null; // the watch over it
  let saidInPage = late || now === PAGE; // it came in one page, where it names none
  let saidNow = late && host.saidLoading(); // ... after Stages was tapped
  const named = () => new Set(STAGES.filter((stage) => message.textContent.includes(` in stage ${listName(stage)}`)).map(({ id }) => id));
  // How far each stage was scrolled, and its settings. (Read while the address is still that of the stage: Back can scroll before it says so.)
  const at = new Map([[PAGE, scrollY]]);
  const sideAt = new Map();
  const asked = () => stageOf(location.hash) ?? PAGE;
  addEventListener("scroll", () => now === asked() && at.set(now, scrollY), { passive: true });
  side.addEventListener("scroll", () => now === asked() && sideAt.set(now, side.scrollTop), { passive: true });

  /** Open what the stage on screen is for. (`entering`: also what a person can close there.) */
  function openContent(entering) {
    const panel = PANELS[now] && $(PANELS[now]);
    if (panel && !panel.open && (entering || now !== "code") && panel.getClientRects().length) {
      panel.open = true;
      openedHere.add(panel);
    }
    if (now === "splits" && host.showSplit(true)) openedHere.add("split");
  }

  /** What was written in the other view sends to a card as this one says it. (Not in a script, and not where a reason stands that a person typed.) */
  function reword() {
    const put = (from, to, key, text) => {
      const placed = placedText(text);
      if (placed !== text && !from.closest("pre, code, textarea, script, .curation-reason, #selection-text, #batch-line, :is(.curation-log, .blind-status) ol")) to[key] = placed;
    };
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) put(texts.currentNode.parentElement, texts.currentNode, "data", texts.currentNode.data);
    for (const node of document.querySelectorAll("[data-room]")) put(node, node.dataset, "room", node.dataset.room);
    told.takeRecords(); // (no news)
  }

  function showPage() {
    delete root.dataset.view;
    delete root.dataset.stage;
    delete root.dataset.message;
    reword();
    for (const { line, place } of lines) if (place.parentNode) place.replaceWith(line);
    for (const panel of openedHere) panel === "split" ? host.showSplit(false) : (panel.open = false);
    openedHere.clear();
    history.scrollRestoration = "auto";
    scrollTo(0, at.get(PAGE) ?? 0);
  }

  /** `focus`: its title gets the keyboard. */
  function show(next, focus) {
    const field = document.activeElement;
    if (field?.matches("input, select, textarea")) field.blur(); // (its value counts now, in every browser)
    const first = now === null;
    const other = now === PAGE;
    now = next;
    if (next === PAGE) return showPage();
    const stage = STAGES.find(({ id }) => id === next);
    root.dataset.view = "stages";
    root.dataset.stage = next;
    if (first || other) {
      const followed = host.followed(); // (before its words change)
      reword();
      if (saidInPage) sends = named();
      saidInPage = false;
      for (const id of followed) sends.delete(id); // (done in one page)
      if (saidNow && message.textContent.trim()) [root.dataset.message, toldAt] = ["", performance.now()];
      saidNow = false;
    }
    // The message was for the stage it was said in. It stays when it sends to this one, or to one not yet on screen, or has only just come.
    if (sends.size) root.dataset.message = ""; // (also after a visit to one page)
    const here = sends.delete(next);
    if (!here && !sends.size && performance.now() - toldAt > 2000) delete root.dataset.message;
    history.scrollRestoration = "manual";
    toStages.href = `#stage=${next}`; // (from one page back to the stage that was on screen last)
    title.textContent = stage.name;
    asks.textContent = stage.asks;
    for (const { line, place } of lines) {
      if (place.parentNode) continue;
      line.replaceWith(place);
      about.append(line);
    }
    group = stage.group ?? group;
    if (stage.group) lastOf.set(group, next);
    drawList();
    drawStatus();
    openContent(true);
    host.entered(next);
    if (focus && !first) title.focus({ preventScroll: true });
    side.scrollTop = sideAt.get(next) ?? 0;
    if (!first || at.has(next)) scrollTo(0, at.get(next) ?? 0);
  }

  function drawList() {
    for (const [id, link] of links) {
      if (id === now) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
      if (id !== "code") link.parentElement.hidden = empty.includes(id);
    }
    for (const [name, list] of lists) {
      const listed = STAGES.filter((stage) => stage.group === name && !empty.includes(stage.id));
      const tab = tabs.get(name);
      list.hidden = tab.hidden = !listed.length;
      if (listed.length) tab.href = `#stage=${(listed.find(({ id }) => id === lastOf.get(name)) ?? listed[0]).id}`;
      list.classList.toggle("listed", name === group);
      tab.classList.toggle("listed", name === group);
      if (name === group) tab.setAttribute("aria-current", "true");
      else tab.removeAttribute("aria-current");
    }
  }

  const put = (element, text) => element.textContent !== text && (element.textContent = text);
  function drawStatus() {
    const facts = host.facts();
    const status = stageStatus(facts);
    for (const [id, link] of links) {
      if (id === "code") continue;
      const { state, text } = status[id];
      const [name, words, mark] = link.children;
      put(words, text);
      put(mark, MARKS[state]);
      link.dataset.state = state;
      const label = spokenStatus(name.textContent, status[id]);
      if (link.getAttribute("aria-label") !== label) link.setAttribute("aria-label", label);
      link.title = text;
    }
    for (const [name, tab] of tabs) {
      const old = STAGES.some(({ id, group: its }) => its === name && !empty.includes(id) && status[id]?.state === "old");
      put(tab.querySelector("i"), old ? "!" : "");
      if (old) tab.setAttribute("aria-label", `${name}, out of date`);
      else tab.removeAttribute("aria-label");
    }
    values.forEach(({ name, value }, k) => {
      const [label, text] = facts.bar.values[k] ?? ["", ""];
      put(name, label);
      put(value, text);
    });
    const { words, message, lock: canLock } = facts.bar;
    put(says, message ? "" : words);
    put(toMessage, message ? words : "");
    toMessage.hidden = !message;
    lock.hidden = !canLock;
    const line = $("split-line");
    const marked = Boolean(line.querySelector(".split-late"));
    if (marked && roles.textContent !== `Calibration/test: ${line.textContent}`) {
      const copy = line.cloneNode(true);
      copy.removeAttribute("id");
      roles.replaceChildren("Calibration/test: ", copy);
    }
    roles.hidden = !marked;
  }

  /** Go where the address says, once no control is pressed. `then`: called when it is on screen, in place of giving its title the keyboard (null: neither). */
  function follow(then) {
    let next = asked();
    if (empty.includes(next)) {
      history.replaceState(history.state, "", "#stage=model");
      next = "model";
    }
    wanted = next;
    whenReleased(() => {
      if (next !== wanted) return; // (asked for another since)
      if (next !== now) show(next, then === undefined);
      then?.();
    });
  }
  /** Go to a stage: a step of its own for Back. `then`: as in follow(). */
  function go(stage, then) {
    if (stage !== wanted) history.pushState(null, "", `#stage=${stage}`);
    follow(then);
  }

  /** The stages an element shows in: null when in every one. */
  function stagesOf(element) {
    let ids = null;
    for (let at = element.closest("[data-stages]"); at; at = at.parentElement.closest("[data-stages]")) {
      const its = at.dataset.stages.split(" ");
      ids = ids ? ids.filter((id) => its.includes(id)) : its;
    }
    return ids;
  }
  /**
   * Show an element, with its stage first if it is in another, and give it the keyboard. It is scrolled to only when it is
   * not in view, and not by the browser: each one treats what is fixed over the page in its own way.
   */
  function bringUp(element) {
    const ids = stagesOf(element);
    const reach = () => {
      const fixed = getComputedStyle(side).position === "fixed" && side.contains(element);
      const upper = fixed ? side.getBoundingClientRect().top : nav.offsetWidth < innerWidth / 2 ? nav.getBoundingClientRect().top : nav.offsetHeight;
      const lower = (!fixed && "message" in root.dataset ? message : bar).getBoundingClientRect().top;
      const { top, bottom } = element.getBoundingClientRect();
      if (top < upper || bottom > lower) (fixed ? side : window).scrollBy(0, top - upper - 12);
      if (!element.matches("button, input, select, textarea, a[href], summary, [tabindex]")) element.tabIndex = -1;
      element.focus({ preventScroll: true });
    };
    if (!ids || ids.includes(now)) reach();
    else if (ids[0] !== "none") go(ids[0], reach);
  }
  lock.addEventListener("click", () => bringUp($("reveal"))); // (it locks nothing: a tap at the edge must not show test results)
  toMessage.addEventListener("click", () => {
    const { message } = host.facts().bar;
    if (message) bringUp($(message));
  });

  // (Shown once no control is pressed: it would come between the finger and what it presses.)
  const tell = () =>
    whenReleased(() => {
      toldAt = performance.now();
      sends = named();
      sends.delete(now);
      saidInPage = now === PAGE;
      if (now !== PAGE && message.textContent.trim()) root.dataset.message = "";
      else delete root.dataset.message;
    });
  told = new MutationObserver(tell);
  told.observe(message, { childList: true, characterData: true, subtree: true });
  // (The page gets as much longer as it is high: what stands last can be scrolled above it. No ResizeObserver: in WebKit a message
  // can come while observers are told of sizes, and would be an error of the page when it was one of them.)
  const room = () => root.style.setProperty("--said", "message" in root.dataset ? `${message.offsetHeight + 8}px` : "0px");
  new MutationObserver(room).observe(root, { attributeFilter: ["data-message"] });
  addEventListener("resize", room);
  if (now === null && !late) tell(); // (written while this was loading)
  close.addEventListener("click", () => {
    sends.clear();
    delete root.dataset.message;
    title.focus({ preventScroll: true });
  });

  let waits = false;
  /** Something the list or a stage says may have changed. */
  function refresh() {
    if (waits || now === null || now === PAGE) return;
    waits = true;
    whenReleased(() => {
      waits = false;
      if (now === PAGE) return;
      const before = empty.join();
      empty = emptyStages({ classes: host.classes() });
      if (empty.join() !== before) drawList();
      if (empty.includes(asked())) follow(null);
      openContent(false); // (a card that this kind of model did not have)
      drawStatus();
    });
  }

  // Both: a link or an address typed by hand says hashchange, Back over the border of the two views only popstate.
  addEventListener("popstate", () => follow());
  addEventListener("hashchange", () => follow());
  // What a card says of itself changes what the list and the bar say (runs, results out of date, messages).
  const watched = new MutationObserver(refresh);
  watched.observe($("app"), { subtree: true, attributes: true, attributeFilter: ["hidden", "disabled"] });
  watched.observe($("error"), { attributes: true, attributeFilter: ["hidden"] });
  new MutationObserver(refresh).observe($("app"), { attributes: true, attributeFilter: ["class"] }); // (its class "stale": a fit that takes a moment)
  follow();
  return { go, bringUp, refresh, now: () => (now === PAGE ? null : now) };
}

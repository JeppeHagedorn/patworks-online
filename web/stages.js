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
  { id: "predict", group: "Use", number: 9, name: "Predict and monitor", short: "Predict & monitor", asks: "Which new predictions can I trust?" },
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
 * card, and whether it was not so already; entered(stage): it is on screen now.
 */
export function attachStages(host) {
  const root = document.documentElement;
  const side = document.querySelector(".side");

  // The list: links, so that each works as links do. In portrait the groups are a row over the stages of one of them.
  const links = new Map();
  const tabs = new Map();
  const lists = new Map();
  for (const group of GROUPS) {
    const items = STAGES.filter((stage) => stage.group === group).map((stage) => {
      const name = stage.short ?? stage.name;
      const link = make("a", { href: `#stage=${stage.id}` }, make("b", {}, stage.number ? `${stage.number} ${name}` : name));
      links.set(stage.id, link);
      return make("li", {}, link);
    });
    lists.set(group, make("div", { className: "stage-group" }, make("h2", {}, group), make("ul", {}, ...items)));
    tabs.set(group, make("a", {}, group));
  }
  links.set("code", $("open-code"));
  const nav = make("nav", { id: "stage-nav" }, make("div", { className: "stage-groups" }, ...tabs.values()), ...lists.values());
  nav.setAttribute("aria-label", "Stages");
  const title = make("h2", { id: "stage-title", tabIndex: -1 });
  const asks = make("p", { id: "stage-asks" });
  document.querySelector(".masthead").after(nav, make("div", { id: "stage-head" }, title, asks));
  // The header is the name and the buttons: the lines about the study, the engine and the offline copy stand at the end of Data.
  const about = make("div", { id: "stage-about" });
  about.dataset.stages = "data";
  $("footer").before(about);
  const lines = ["lede", "engine", "offline-status"].map((id) => ({ line: $(id), place: document.createComment(id) }));

  // The header is as high as its buttons need; what stands beside the page begins under it.
  new ResizeObserver(([{ target }]) => root.style.setProperty("--head", `${target.offsetHeight}px`)).observe(document.querySelector(".masthead"));

  let now = root.dataset.view === "stages" ? null : PAGE; // what is on screen (null: a stage that boot.js set, still without its list)
  let wanted = now; // what the address asked for last
  let empty = []; // the stages without anything to show
  let group = GROUPS[0]; // in portrait: whose stages are listed
  const openedHere = new Set(); // panels opened with a stage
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

  function showPage() {
    delete root.dataset.view;
    delete root.dataset.stage;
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
    now = next;
    if (next === PAGE) return showPage();
    const stage = STAGES.find(({ id }) => id === next);
    root.dataset.view = "stages";
    root.dataset.stage = next;
    history.scrollRestoration = "manual";
    title.textContent = stage.name;
    asks.textContent = stage.asks;
    for (const { line, place } of lines) {
      if (place.parentNode) continue;
      line.replaceWith(place);
      about.append(line);
    }
    group = stage.group ?? group;
    drawList();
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
      if (listed.length) tab.href = `#stage=${listed[0].id}`;
      list.classList.toggle("listed", name === group);
      tab.classList.toggle("listed", name === group);
    }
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
    });
  }

  // Both: a link or an address typed by hand says hashchange, Back over the border of the two views only popstate.
  addEventListener("popstate", () => follow());
  addEventListener("hashchange", () => follow());
  follow();
  return { go, refresh, now: () => (now === PAGE ? null : now) };
}

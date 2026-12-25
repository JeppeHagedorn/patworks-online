// The page in stages (web/stages.js) for a check that was written for the page
// as one: node tools/check_page_core.mjs --view=stages.
//
// Every page of the app then opens in stages, and before a control is used its
// stage is shown, as a person does it: by going there (the address), which
// leaves a field typed in and waits while something is pressed. What a check
// reads or changes by a script of its own needs no stage, but for what only a
// screen has: onScreen().

export const VIEWS = ["page", "stages"];
const asked = process.argv.find((arg) => arg.startsWith("--view="))?.slice("--view=".length) ?? "page";
if (!VIEWS.includes(asked)) {
  console.error(`Unknown view ${JSON.stringify(asked)}: choose ${VIEWS.join(" or ")}.`);
  process.exit(2);
}
/** Were the stages asked for (--view=stages)? */
export const inStages = asked === "stages";

/** What a check calls in the page (nothing here is there in one page): `inEach(measure)`: what `measure` returns in each stage, without going there; `show(element)`: go to a stage it is in. */
const inPage = () => {
  const root = () => document.documentElement; // (this runs before there is one)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const go = async (stage) => {
    if (root().dataset.stage === stage) return;
    // (A stage opens the panel it is for: a check that opens it next would close it.)
    const closed = [...document.querySelectorAll("details:not([open])")];
    location.hash = `stage=${stage}`;
    for (let k = 0; k < 100 && root().dataset.stage !== stage; k++) await wait(10);
    for (const panel of closed) if (panel.open) panel.dataset.openedByStage = "";
  };
  globalThis.staged = {
    go,
    async show(element) {
      let stages = null;
      for (let at = element.closest("[data-stages]"); at; at = at.parentElement.closest("[data-stages]")) {
        const its = at.dataset.stages.split(" ");
        stages = stages ? stages.filter((one) => its.includes(one)) : its;
      }
      if (root().dataset.stage && stages?.length && stages[0] !== "none" && !stages.includes(root().dataset.stage)) await go(stages[0]);
    },
    /** Is it the title of a panel that its stage has just opened? (Once: the next press closes it.) */
    openedAlready(element) {
      const panel = element.closest("summary")?.parentElement;
      if (!panel?.open || !("openedByStage" in panel.dataset)) return false;
      delete panel.dataset.openedByStage;
      return true;
    },
    inEach(measure) {
      const shown = root().dataset.stage;
      if (!shown) return [measure()]; // (monitor.html)
      const all = [...document.querySelectorAll("#stage-nav li:not([hidden]) a, #open-code")].map((link) => {
        root().dataset.stage = link.hash.slice("#stage=".length);
        return measure();
      });
      root().dataset.stage = shown;
      return all;
    },
  };
};

/** Before a check reads by a script of its own what only a screen shows (a plot, a place): go to a stage that has `selector`. Nothing in one page. */
export const onScreen = (page, selector) => page.evaluate((which) => globalThis.staged?.show(document.querySelector(which)), selector);

const ACTS = ["click", "dblclick", "tap", "check", "uncheck", "setChecked", "fill", "selectOption", "press", "hover", "focus", "isVisible", "dispatchEvent"];

/** Let every page this browser opens be in stages. */
export function openInStages(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    await context.addInitScript(inPage);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => staged(await newPage());
    return context;
  };
}

function staged(page) {
  const goto = page.goto.bind(page);
  page.goto = (address, ...options) => {
    const url = new URL(address);
    if (url.pathname !== "/" || url.hash || url.searchParams.has("view")) return goto(address, ...options);
    return goto(`${url.origin}/?view=stages${url.search.replace("?", "&")}`, ...options);
  };
  const show = async (element) => element?.evaluate((node) => globalThis.staged?.show(node)).catch(() => {}); // (gone meanwhile: what comes next says so)
  // A locator's own: the prototype is that of every page.
  const locators = Object.getPrototypeOf(page.locator("body"));
  if (!locators.staged) {
    locators.staged = true;
    for (const name of [...ACTS, "boundingBox"]) {
      const act = locators[name];
      locators[name] = async function (...options) {
        await show((await this.elementHandles())[0]);
        return act.apply(this, options);
      };
    }
  }
  for (const name of ACTS) {
    const act = page[name].bind(page);
    page[name] = async (selector, ...options) => {
      // The Calibration and test card is a stage here, and its button is not on screen. (A page of an older commit has no stages.)
      if (name === "click" && selector === "#split-toggle" && (await page.evaluate(() => Boolean(document.documentElement.dataset.stage)))) return page.evaluate(() => globalThis.staged.go("splits"));
      const element = await page.$(selector);
      await show(element);
      if (name === "click" && (await element?.evaluate((node) => globalThis.staged?.openedAlready(node)))) return;
      return act(selector, ...options);
    };
  }
  // (A person who waits for something to come on screen is where it comes.)
  const wait = page.waitForSelector.bind(page);
  page.waitForSelector = async (selector, options = {}) => {
    if ((options.state ?? "visible") === "visible") await show(await wait(selector, { ...options, state: "attached" }));
    return wait(selector, options);
  };
  return page;
}

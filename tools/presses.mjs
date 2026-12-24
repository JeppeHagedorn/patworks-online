// A press on the page that is held while something comes from outside: a fit's
// result, another tab's change, a log that comes free. Shared by the checks.
// The rule they check is web/press.js: nothing is written while a control is
// pressed, and what waited is on screen when the button's own handler runs.

const drawn = (page) => page.evaluate(() => globalThis.patworksPage.engine().drawn);
const place = (page, selector) => page.evaluate((q) => {
  const box = document.querySelector(q)?.getBoundingClientRect();
  return box ? [Math.round(box.x), Math.round(box.y)].join() : "gone";
}, selector);

/** The worker has answered a fit asked for after `posted` requests (its answer may wait for the end of a press). */
export const answered = (page, posted) => page.waitForFunction((count) => globalThis.patworksPage.engine().posted > count && !globalThis.patworksPage.engine().busy, posted, { timeout: 60000 });

/**
 * Press `selector` `x` px from its left and `y` px from its top edge (from its
 * bottom edge when negative), let `comes` happen while it is down, wait `rest`
 * ms more, and release. `how`: "mouse", "touch" or "space". Returns
 * [still, during, atClick]: the control did not move; how many results were
 * drawn while it was down; and how many when the click reached it (null:
 * there was no click).
 */
export async function pressWhile(page, selector, comes, { x = 15, y = 9, how = "mouse", rest = 250 } = {}) {
  await page.evaluate((q) => {
    const control = document.querySelector(q);
    control.scrollIntoView({ block: "center" });
    globalThis.drawnAtClick = null;
    control.addEventListener("click", () => (globalThis.drawnAtClick = globalThis.patworksPage.engine().drawn), { once: true, capture: true });
  }, selector);
  const box = await page.locator(selector).first().boundingBox();
  const [px, py] = [box.x + x, box.y + (y < 0 ? box.height : 0) + y];
  if (how === "space") await page.focus(selector);
  const before = await drawn(page);
  const at = await place(page, selector);
  let release;
  if (how === "touch") {
    const touch = await page.context().newCDPSession(page).catch(() => null);
    if (touch) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: px, y: py }] });
      release = () => touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      // Only Chromium's own protocol holds a finger down. Elsewhere the finger's landing is an event made here, and its
      // release a whole tap at the same place (press.js takes no click made by a script for a release).
      await page.evaluate(([x, y]) => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0, buttons: 1, pointerId: 78, pointerType: "touch", clientX: x, clientY: y })), [px, py]);
      release = () => page.touchscreen.tap(px, py);
    }
  } else if (how === "space") {
    await page.keyboard.down(" ");
    release = () => page.keyboard.up(" ");
  } else {
    await page.mouse.move(px, py);
    await page.mouse.down();
    release = () => page.mouse.up();
  }
  await comes();
  await page.waitForTimeout(rest);
  const [still, during] = [(await place(page, selector)) === at, (await drawn(page)) - before];
  await release();
  await page.waitForTimeout(100);
  const click = await page.evaluate(() => globalThis.drawnAtClick);
  return [still, during, click === null ? null : click - before];
}

/**
 * Wait until what stands beside the page in stages has taken over the height of the header (a new one, after a change of
 * size, letters or stage): stages.js measures it a frame later. A person sees nothing of it; a check can be quicker.
 */
export const underHeader = (page) => page.waitForFunction(() => {
  const root = document.documentElement;
  return root.dataset.view !== "stages" || !document.getElementById("stage-nav") || root.style.getPropertyValue("--head") === `${document.querySelector(".masthead").offsetHeight}px`;
}, null, { timeout: 10000 });
/** Give the page another size, and wait for that. */
export async function resized(page, size) {
  await page.setViewportSize(size);
  await underHeader(page);
}

/** Letters 10 % wider than those of this machine, as a style: other fonts wrap at other places. */
export const WIDE_LETTERS = "* { letter-spacing: 0.06em !important }";
/** The page as wide as an iPad upright, on its side and beside another app, a phone, and a desktop. */
export const WIDTHS = [375, 507, 768, 1024, 1194];
/** Changes of settings whose results say other things: longer and shorter names, designs, rules, plain spectra. [control, value] each. */
export const CHANGES = [["pre-filter", "sg1"], ["pre-baseline", "asls"], ["pre-scatter", "emsc"], ["model", "pcr"], ["cv-method", "loo"], ["lv", "vandervoet"], ["lv", "2"], ["pre-scatter", "none"], ["pre-filter", "none"], ["pre-baseline", "none"], ["model", "pls"], ["pre-scatter", "snv"], ["cv-method", "venetian"], ["lv", "auto"]];

/**
 * What the results of `changes` move: each change is made while the worker's answer is held back; every control on
 * screen (and every plot, which is pressed too; in stages also the list and the bar) is measured at each width, then again once the result is drawn.
 * Returns a line for each control that moved, with the change, the width and by how many px (across, down); `leave`: a
 * selector of what is not looked at; `stages`: the page is in stages, and is measured in each of these.
 */
export async function movedByResults(page, { changes = CHANGES, widths = WIDTHS, wide = [768, 1024], leave = null, stages = null } = {}) {
  const size = page.viewportSize();
  const measure = async () => {
    const out = new Map();
    for (const wider of [false, true]) {
      const style = wider ? await page.addStyleTag({ content: WIDE_LETTERS }) : null;
      for (const width of wider ? wide : widths) {
        await resized(page, { width, height: width > 1000 ? 768 : 1024 });
        out.set(`${width}${wider ? " wide letters" : ""}`, await page.evaluate(([not, stages]) => {
          const seen = new Map();
          const root = document.documentElement;
          const shown = root.dataset.stage;
          for (const stage of stages ?? [null]) {
            if (stage) root.dataset.stage = stage;
            const main = document.querySelector("main").getBoundingClientRect();
            const bar = document.getElementById("model-bar"); // (fixed to the window, not in the page)
            for (const element of document.querySelectorAll("main :is(button, select, input, textarea, summary, label.button, label.check, canvas), #stage-nav a, #model-bar button")) {
              if (element.offsetHeight < 3 || !element.checkVisibility() || (not && element.closest(not))) continue;
              const { x, y } = element.getBoundingClientRect();
              const from = bar?.contains(element) ? { x: 0, y: 0 } : main;
              const words = element.id || `${element.closest("[id]")?.id ?? ""} ${element.localName} ${(element.dataset.export ?? element.dataset.from ?? element.textContent).trim().slice(0, 24)}`;
              seen.set(stage ? `${stage}: ${words}` : words, [Math.round(x - from.x), Math.round(y - from.y)]);
            }
          }
          if (stages) root.dataset.stage = shown;
          return [...seen];
        }, [leave, stages]));
      }
      await style?.evaluate((node) => node.remove());
    }
    return out;
  };
  const moved = [];
  for (const [id, value] of changes) {
    await page.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    const posted = await page.evaluate(([control, to]) => {
      const before = globalThis.patworksPage.engine().posted;
      const element = document.getElementById(control);
      if (element.type === "checkbox") element.checked = to;
      else element.value = to;
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return before;
    }, [id, value]);
    await page.waitForFunction((count) => globalThis.patworksPage.engine().posted > count, posted, { timeout: 30000 });
    await page.waitForTimeout(50);
    const before = await measure();
    const drawnBefore = await drawn(page);
    await page.evaluate(() => globalThis.patworksPage.slowWorker());
    await page.waitForFunction((count) => globalThis.patworksPage.engine().drawn > count && !document.body.dataset.busy, drawnBefore, { timeout: 60000 });
    await page.waitForTimeout(50);
    for (const [width, controls] of await measure()) {
      const was = new Map(before.get(width));
      for (const [control, at] of controls) {
        const from = was.get(control);
        if (from && (from[0] !== at[0] || from[1] !== at[1])) moved.push(`${id} ${value}, ${width}: ${control} ${at[0] - from[0]}, ${at[1] - from[1]}`);
      }
    }
  }
  await page.setViewportSize(size);
  return moved;
}

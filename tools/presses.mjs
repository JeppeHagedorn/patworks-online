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

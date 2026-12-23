// One rule for presses. A browser gives a press its click only if the finger
// (or the mouse button) goes up on the element it went down on. A result that
// comes in between can move that element or replace it, and the press is lost
// without a word. So while a control is pressed, nothing from outside is
// written into the page: a fit's result, what another tab stored, a decision
// whose log came free all wait here, in order, until the press is over.
//
// The press is over in the click itself, before the button's own handler: what
// waited is on screen when the handler runs, so that Lock locks the model the
// person sees. Without a click it is over soon after the finger goes up, at
// once when the press turns into a scroll or the page is hidden, and after
// LONGEST in any case, so that a release nobody told us of stops nothing.
//
// What this cannot do: a result written before the finger lands still moves the
// button away from under it. The room the page reserves (reserveRoom in
// app.js) is for that.
//
// Never wait for the end of a press while holding a Web Lock: other tabs would
// wait with it.

const PRESSED = "button, a[href], summary, label, canvas, input[type=checkbox], input[type=radio], input[type=file], [role=button]";
// With a finger also fields and selects; a mouse press on a select opens its list, and its release may never be reported.
const TOUCHED = `${PRESSED}, select, input, textarea`;
const BY_SPACE = "button, summary, input[type=checkbox], input[type=radio], input[type=file], [role=button]"; // (Enter clicks as it goes down)
const BOXES = "input[type=checkbox], input[type=radio]";
const LONGEST = 5000;
// Safari may send the click of a tap some time after the finger went up.
const LATE_CLICK = 400;

let by = null; // what presses now: a pointer's id, "space", or null
let timer = 0;
const waiting = [];

function begins(what) {
  by = what;
  endsIn(LONGEST);
}
function endsIn(ms) {
  clearTimeout(timer);
  timer = setTimeout(ends, ms);
}
function ends() {
  clearTimeout(timer);
  by = null;
  for (const write of waiting.splice(0)) {
    try {
      write();
    } catch (error) {
      reportError(error); // (the next one is written all the same)
    }
  }
}

/** Is a control pressed now? */
export const isPressed = () => by !== null;
/** `write` now, or once no control is pressed. */
export function whenReleased(write) {
  if (isPressed()) waiting.push(write);
  else write();
}
/** Resolves once no control is pressed (null, at once, when none is). */
export const released = () => (isPressed() ? new Promise((resolve) => waiting.push(resolve)) : null);
/** An event handler (of a worker's messages or errors) that waits while a control is pressed; `atOnce` does not wait. */
export const afterPress = (handler, atOnce) => (event) => {
  atOnce?.(event);
  whenReleased(() => handler(event));
};

/** The checkbox or radio button that a click on `target`, inside its label, will tick; null for any other target. */
function labelledBox(target) {
  const nearest = target.closest?.("label, a[href], button, summary, select, textarea, input"); // (a button in a label does its own work)
  return nearest?.control?.matches(BOXES) ? nearest.control : null;
}

/** Follow the presses of this page. */
export function watchPresses() {
  const on = (type, run) => window.addEventListener(type, run, { capture: true, passive: true });
  on("pointerdown", (event) => {
    if (event.isPrimary && event.button === 0 && event.target.closest?.(event.pointerType === "mouse" ? PRESSED : TOUCHED)) begins(event.pointerId);
  });
  on("pointerup", (event) => event.pointerId === by && endsIn(LATE_CLICK));
  on("pointercancel", (event) => event.pointerId === by && ends());
  // (Promises that waited go on before the next listener, so before the button's own. Clicks made by a script are no release.)
  let ticked = null;
  on("click", (event) => {
    ticked = null;
    if (!isPressed() || !event.isTrusted) return;
    const box = event.target.closest?.(BOXES);
    const labelled = box ? null : labelledBox(event.target);
    if (box) ticked = { box, checked: box.checked };
    else if (labelled && !labelled.disabled) ticked = { box: labelled, checked: labelled.checked };
    ends();
  });
  // A checkbox is already ticked when its click comes, and its handler (change) reads it afterwards: what the person chose
  // stands, whatever the writes that waited made of it. When its label is pressed the browser ticks it after this click: it
  // is put back as the person saw it, for the browser to turn. (A listener of its own, after the promises that waited.)
  on("click", () => {
    if (ticked && !ticked.box.disabled) ticked.box.checked = ticked.checked; // (one those writes switched off keeps what they made of it)
    ticked = null;
  });
  on("keydown", (event) => event.key === " " && !event.repeat && event.target.closest?.(BY_SPACE) && begins("space"));
  on("keyup", (event) => event.key === " " && by === "space" && endsIn(0)); // (its click comes with this event)
  document.addEventListener("visibilitychange", () => isPressed() && ends());
}

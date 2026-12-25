// What many parts of the page share: the settings, the study and the result
// on screen, what the page knows of each study's logs, and whether it is
// busy. Imports nothing, so that every module of the page can import it.
//
// An imported variable always shows its value of now, but only the module
// that declares it can set it. So each one that others set has a put…()
// here, and the same holds for the variables of records.js, locked-model.js,
// log-views.js and curation.js. What those modules call of app.js it hands
// them once, before it starts (connectRecords() and the like): only what
// never changes (functions and constants), as a variable handed over would
// keep its first value for ever (tools/check_moved.mjs looks for that).

export const state = {
  preprocess: "snv",
  recipe: null, // steps that the controls cannot show, in the place of the preprocessing (which then keeps what the hidden controls have) and of the model's options: see chainOf
  model: "pls", // the model: "pls" or "pcr" (regression), "plsda" (classification; analysis.js MODELS)
  classes: null, // PLS-DA's class definition: null, "column" or "cut:a,b,..." (analysis.js parseClasses)
  from: 400,
  to: 2250,
  cvMethod: "venetian",
  folds: 5,
  seed: 7201,
  lv: "auto",
  pcX: 1,
  pcY: 2,
  view: "raw",
  showTest: true,
  selected: null, // { set: "cal" | "test", index }: follows one beer through every plot
  // Blind mode: test outcomes stay hidden until the model is locked. Every
  // model whose test results were then seen is logged in `exposures`, which
  // survives "Blind again", reloads and further edits.
  blind: false,
  revealed: false,
  exposures: [], // { at, how: "locked" | "seen after locking" | "blind mode switched off", model, key }
  audit: false, // true from the first time blind mode is switched on: from then on every exposure is logged
  script: "", // the script cell's text
  // Curation, kept per study: calibration samples left out of the model
  // (predicted as new samples) and variable ranges left out after the
  // preprocessing, with a log of every decision that only grows.
  excluded: [], // { id, reason, at }
  excludedRanges: [], // [low, high] in axis units, inclusive
  curationLog: [], // { at, action, id | range, reason, testSeen }
  dragMode: "window", // what a drag across the spectra does: "window" | "exclude"
  // A study with batches (see the batches section); unused by any other.
  batchSource: "column", // the batches in use: "column" (the study's: its file's column, or those given in their place), or "none" (set aside: designs and scores by row)
  batchWhole: true, // keep batches whole in the cross-validation
  batchUnit: "batch", // the error's unit: "batch", "row" or "mean" (batches.js BATCH_UNITS)
  batchReason: null, // { text, for }: why a design may split batches, and the design it was typed for
  batchUnitOf: null, // the older design by row (designSignature) that brought "row" as its unit; null: the unit is the default, or a person's choice
};

export let study = null;
export let result = null;
export let studyDataset = null; // the same study as a patworks.js Dataset, for the recipe

// The study on screen: the bundled beer, or spectra opened from a file.
export const info = () => study.info;
export const hasTest = () => study.test.y.length > 0;

export let outdated = false;

/** Where the cards that a message sends to are, when the page is in stages: each stage as its list names it (stages.js). */
const PLACES = {
  Curation: "1 Data", "Calibration and test": "3 Splits", "Cross-validation": "3 Splits", Batches: "3 Splits",
  Preprocessing: "4 Preprocess", "Latent variables": "6 Model", Classes: "6 Model",
};
/** The name of a card for a message; in stages with its stage: "Batches in stage 3 Splits". (Under Node there is no page.) */
export const placeOf = (card) => (globalThis.document?.documentElement.dataset.view === "stages" ? `${card} in stage ${PLACES[card]}` : card);
/** A text that may have been written in the other view, as the one on screen says it: a stage is named where there are stages, and only there. */
export function placedText(text) {
  if (placeOf("Batches") === "Batches") return Object.entries(PLACES).reduce((said, [card, stage]) => said.replaceAll(`${card} in stage ${stage}`, card), text);
  return text.replace(SENT_TO, (_, under = "", card = "Calibration and test") => under + placeOf(card));
}
// ("Calibration and test (which is open) now offers …": splitFileProblem() in app.js.)
const SENT_TO = new RegExp(`\\b(?:(under )(${Object.keys(PLACES).join("|")})\\b(?! in stage )|Calibration and test(?: \\(which is open\\))?(?= now offers))`, "g");

// What opening a study with batches, or one locked here, replaced, for the next study: the design in use before (`design`), and
// the preprocessing, model and choice of components that the model it opened with brought with it
// (`replaced`: [setting, before, brought]). Batches given to such a study replace its design again, until they are taken away:
// then `outer` is what the study itself had replaced.
export let beforeBatches = null;

// Busy while a fit runs or a write to the logs waits for its turn (checks wait for both).
export let computing = false;
export let operations = 0;
let tellBusy = () => {}; // (this module imports nothing: who shows whether the page is busy says so here)
export const onBusy = (tell) => (tellBusy = tell);
export function refreshBusy() {
  if (computing || operations) document.body.dataset.busy = "1";
  else delete document.body.dataset.busy;
  tellBusy();
}

// Each study's blind state and log, also in memory: a round trip through
// another file must not lose it where storage is missing or not yet written.
export const studyRecords = new Map();
// Each study's curation, also in memory, for the same reason.
export const curationRecords = new Map();

export let splitBusy = false;

export const putStudy = (value) => (study = value);
export const putStudyDataset = (value) => (studyDataset = value);
export const putOutdated = (value) => (outdated = value);
export const putOperations = (value) => (operations = value);
export const putBeforeBatches = (value) => (beforeBatches = value);
export const putComputing = (value) => (computing = value);
export const putResult = (value) => (result = value);
export const putSplitBusy = (value) => (splitBusy = value);

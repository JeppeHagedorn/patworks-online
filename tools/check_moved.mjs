#!/usr/bin/env node
// Code moved from web/app.js into modules beside it (B5, wave 11), and what the
// modules and app.js give each other.
//
// Without arguments, what holds for good:
//   - what a module gets from app.js (connectRecords() and the like) is what it
//     declares for it, and never a variable that is set again: the module
//     would keep its first value for ever, and nothing would say so;
//   - no file assigns a variable that it imports (that throws, but only once
//     the line runs): the module that declares it has a put…() for that;
//   - every name imported from another file of web/ is exported there.
//
// With --from=<revision>, that the move changed nothing, as it was when the
// move was made (`--from=fdab075`): every declaration and every line that runs
// at the start in that revision's app.js is in app.js or one of the modules,
// once, letter for letter, except that an assignment to a variable of another
// module is a call of its put…(); and there is nothing else. What differs in
// another way is named below. (Later work changes these functions; then this
// part has done its work.)
//
//   node tools/check_moved.mjs [--from=<revision>]
//
// Exits non-zero on any failure.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { codeOf } from "./js_source.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = process.argv.find((arg) => arg.startsWith("--from="))?.slice(7);

/** The files that the code of the old app.js is in now. */
const PARTS = ["app.js", "page-state.js", "log-entries.js", "records.js", "locked-model.js", "log-views.js", "curation.js"];
/** Written by hand, as the mover cannot: by declaration, [as it was, as it is]. */
const BY_HAND = {
  setBatches: [["({ study, dataset: studyDataset } = undo);", "putStudy(undo.study);\n    putStudyDataset(undo.dataset);"]],
  fitSettings: [["({ study, dataset: studyDataset } = result.fittedOn);", "putStudy(result.fittedOn.study);\n        putStudyDataset(result.fittedOn.dataset);"]],
  changeTogether: [["({ holding, openedKey, keptCount } = before);", "putHolding(before.holding);\n    putOpenedKey(before.openedKey);\n    putKeptCount(before.keptCount);"]],
  OFFLINE_PROTOCOL: [["= 14;", "= 19;"]], // (the offline copy has the new files)
};
/** Words changed since the move, so that they are true in the one-page view and in stages: by declaration, [as they were, as they are]. The rest is compared as before. */
const WORDS = {
  NOT_STORED: [["(see the warning above)", "(see the warning)"]],
  fitSettings: [
    ["${error.message} Change the settings above and", "${error.message} Change the settings and"],
    ["change the other settings above, or", "change the other settings, or"],
    [": \"Change the settings above and", ": \"Change the settings and"],
  ],
  openAnalysisNow: [
    ["storage panel under the tiles now", "storage panel now"],
    ["(see the warning above)", "(see the warning)"],
    ['? "Remove copied entries (under Curation) to make room, or open it and accept. "', '? `Remove copied entries (under ${placeOf("Curation")}) to make room, or open it and accept. `'],
    ["the design under Cross-validation to", 'the design under ${placeOf("Cross-validation")} to'],
  ],
  excludeRange: [
    ['curationStatus("Not excluded: the recipe', "curationStatus(`Not excluded: the recipe"],
    ['instead (under Preprocessing).");', 'instead (under ${placeOf("Preprocessing")}).`);'],
  ],
  fitWithoutRule: [["again under Latent variables to", 'again under ${placeOf("Latent variables")} to']],
  changeTogether: [["(see the warning above)", "(see the warning)"]],
  setStudyText: [
    ["public module, with the settings above", "public module, with the page's settings"],
    ["against patworks.js, with the settings above", "against patworks.js, with the page's settings"],
  ],
  switchStudy: [["(see the message above); change the settings and\"} press Use the settings above.", "(see its message); change the settings and\"} press Use the page's settings."]],
  splitShown: [
    ["of Appendix A2: every number below is", "of Appendix A2: every number on this page is"],
    ["the file's roles: every number below is", "the file's roles: every number on this page is"],
  ],
  applySplit: [["(see the warning above)", "(see the warning)"]],
  splitFileProblem: [
    ["(under Calibration and test)", '(under ${placeOf("Calibration and test")})'],
    ['"Calibration and test (opened above the settings) now', '`${stages?.now() ? placeOf("Calibration and test") : "Calibration and test (which is open)"} now'],
    ['open the file again. Nothing changed."\n', "open the file again. Nothing changed.`\n"],
  ],
};
/** Both together. */
const byHandAndWords = () => Object.fromEntries([...new Set([...Object.keys(BY_HAND), ...Object.keys(WORDS)])].map((what) => [what, [...(BY_HAND[what] ?? []), ...(WORDS[what] ?? [])]]));
/** Changed since the move, on purpose, or new: by declaration, why. */
const SINCE = {
  // Also when the page is drawn again:
  keepAgain: "a recipe that waits for room is written after the log entries that do",
  storeAgain: "new: what keepAgain has tried first",
  retryHeldElsewhere: "resolves once it was tried",
  writeOthersAgain: "new: was a part of roomFreed; what another tab removed stays removed",
  logToBeer: "an entry that finds no room is said at once, and kept as those of a study left are",
  roomFreed: "calls writeOthersAgain for that part",
  openAnalysisNow: "a file of format 5 or above gets a sentence of its own; the gaps filled here must be those of the file; says why corrected numbers differ; once it is opened, takes away the words that it is still to be",
  // A file with other columns chosen (`~read-…`) is a study of its own; hidden with some, hidden with all:
  HIDDEN_HOW: "new: what the log then says",
  EXPOSURE_KINDS: "has HIDDEN_HOW",
  seenExposures: "new: the entries that say that test results were seen",
  testSeen: "asks seenExposures",
  familySeen: "asks seenExposures",
  summarised: "asks seenExposures, and keeps a log that says of nothing seen",
  fileKeyOf: "new",
  otherReadings: "new",
  hiddenReadings: "new",
  fileRecordHidden: "asks the file with other columns too",
  switchStudy: "a file whose test set is hidden with other columns opens hidden",
  start: "begins with bindStages; a script run is logged for the file with other columns too, while they are hidden",
  // A number that a correction of the engine changed: why
  update: "writes the line of the study again (showLede); its texts are functions of their own",
  openedText: "says so of a model that was locked before the correction",
  // The person says what the columns of a file are (columns-card.js):
  readWithBatches: "asks what every column is, not only which holds the batches; and again for the study on screen",
  batchLikeResponse: "the page asks what each column holds",
  groupOption: "every reading option, as code",
  spectraDataset: "takes the reading options",
  spectraCode: "takes the reading options",
  readingProblem: "new: whether a saved analysis was read with the columns of the study on screen",
  splitStudy: "the record's name says which columns were chosen",
  bindControls: "as the page is left, log entries are stored before a recipe that waits for room; and the button Columns…",
  registerOffline: "the worker of an earlier version answers until this version's has a whole copy",
  // Spectra with gaps are filled along the spectrum at opening, after a question:
  withoutGaps: "new: the question, and the filling",
  gapsText: "new: what was filled, or left to the model, in words",
  unfit: "tells infinite values, missing reference values and empty spectra apart; gaps are no reason",
  openSpectra: "asks withoutGaps; can read the file of the study on screen again, with other columns",
  openSpectraSet: "asks withoutGaps; can read the files of the study on screen again, with other columns",
  ledeRecipe: "new",
  showLede: "new: was a part of setStudyText",
  ledeText: "new: was a part of setStudyText, and says what was filled, or that the model on screen does it",
  setStudyText: "calls showLede for that part; shows the button Columns…",
  // A recipe whose first step fills gaps gets them back, in every route that fits what is on screen:
  fillsGaps: "new",
  recipeFillsGaps: "new",
  withTheirGaps: "new",
  fitRows: "new",
  cellsOf: "new",
  filledCells: "new",
  studyToFit: "new: was a part of studyMessage, with where the gaps were",
  studyMessage: "sends studyToFit",
  analyzeHere: "fits studyToFit",
  checkedModel: "takes its rows from fitRows, and has the filled ones beside them; hands over the text of the settings asked for, and keepRoom",
  transferModel: "takes its test rows from fitRows",
  diagnosticsHost: "takes its rows from fitRows; hands over keepRoom",
  gapSource: "new: the filling, in the generated code",
  OWN_GAPS: "new: what the code says of a recipe that fills them itself",
  gapsBack: "new: the code that gives rows their gaps back",
  dataCode: "fills the gaps, or gives them back; every reading option",
  recipeGapsText: "new",
  stepsKey: "has recipeGapsText, which depends on the study",
  showRecipeSteps: "says that the first step fills the gaps itself, or that a later one finds none",
  withConfirmation: "the recipe says what was filled",
  // ... a saved analysis needs them filled again:
  KNOWN_FEATURES: "has filled-gaps and column-choice",
  savedGaps: "new",
  gapsFileProblem: "new",
  analysisFile: "has the gaps and the columns",
  // ... and the raw view shows them:
  gapsOfSpectrum: "new",
  strokeSpectrum: "breaks the line at a gap",
  hoverSpectra: "says that a value was filled",
  // The texts of the plots and of the model have their room before a result comes:
  reserveRoom: "for the texts of the plots too",
  keepRoom: "new: was a part of reserveRoom",
  reach: "new: was a part of reserveRoom",
  asked: "new: the settings asked for last",
  longestHints: "new: the longest texts of the plots",
  ...Object.fromEntries(["curveTitle", "curveHint", "predictedHint", "residualHint", "pcaHint", "shareHint", "blindShareHint", "coefHint", "outliersHint"].map((name) => [name, "new: the text was written in update or showModelLabels"])), // (outliersHint also says why a limit of T² or Q is not there)
  showModelLabels: "its texts are functions of their own",
  shownCuration: "of any request",
  modelText: "of any request",
  designWords: "of any request",
  markOutdated: "stops what is in the wrappers of the stages, not the wrappers",
  fitSettings: "writes the line under the preprocessing steps when a fit is asked for; room for the diagnostics' text",
  classHost: "hands over keepRoom",
  // The page in stages:
  spectraHint: "takes what is pressed beside Drag, so that the longest text has its room; names the stage that has the list to restore from",
  whenSaid: "new: whatOf when the last message about a file was written",
  whatOf: "new: what such a message can ask to change",
  saidLoading: "new: whether it was written while stages.js was loading",
  // A split offered by a saved analysis, which is still to be opened once it is applied:
  unopened: "new: that analysis",
  OPEN_AGAIN: "new: how the words that say so begin",
  applySplit: "says so at the end",
  bindStages: "new: loads stages.js for an address that names a stage, and remembers the view chosen",
  lockSeen: "new: the lock in the log, read once",
  lockedModel: "new: which model was locked last",
  stageFacts: "new: what the list of the stages and the bar say",
  stagesHost: "new: what stages.js does through the page",
  stages: "new",
  PLACES: "new: the stages of the cards that messages send to",
  placeOf: "new: the name of a card, in stages with its stage",
  placedText: "new: a text of the other view in the words of this one",
  SENT_TO: "new: what sends to a card, for placedText",
  CURATION_WAITS: "how the message begins: the rest names the stage of Batches",
  curationWaitsText: "new: the whole of it",
  curationWaits: "says curationWaitsText",
  leaveAddress: "keeps what is left, for the addresses of the steps before",
  settingsInAddress: "new: what the address says of the settings",
  followAddress: "new: an address of an earlier step says no other settings",
  bindModelChecks: "loads its card also when a stage has opened it before",
  bindTransfer: "loads its card also when a stage has opened it before",
  splitHost: "hands over bringUp",
  stagesLoading: "new",
  bringUp: "new: focusLater, with the stage first",
  openRecipe: "shows Preprocess to who is still in the stage where the file was chosen",
  recipeHost: "bringUp for the calibration and test rows",
  bindSplitCard: "bringUp for Restore",
  bindBatchControls: "the keyboard stays on the page when Splits is not on screen",
  finishUpdate: "tells the stages",
  refreshBusy: "tells the stages",
  tellBusy: "new: whom refreshBusy tells",
  onBusy: "new: sets tellBusy",
};

let failures = 0;
const check = (what, wrong) => {
  if (wrong.length) failures++;
  console.log(`${wrong.length ? "FAIL" : "ok  "} ${what}${wrong.length ? `:\n       ${wrong.slice(0, 20).join("\n       ")}${wrong.length > 20 ? `\n       and ${wrong.length - 20} more` : ""}` : ""}`);
};

/** The end of the brackets that open at `at`. */
function closing(code, at) {
  let k = at;
  for (let depth = 0; k < code.length; k++) if ((depth += "([{".includes(code[k]) ? 1 : ")]}".includes(code[k]) ? -1 : 0) === 0) return k;
  throw new Error("brackets that are not closed");
}
/** `text` cut at the commas outside brackets, trimmed; `code` is the same with blanks for what is not code. */
function parts(text, code) {
  const out = [];
  let began = 0;
  for (let k = 0, depth = 0; k <= code.length; k++) {
    if (k === code.length || (code[k] === "," && depth === 0)) {
      out.push(text.slice(began, k).trim());
      began = k + 1;
    } else depth += "([{".includes(code[k]) ? 1 : ")]}".includes(code[k]) ? -1 : 0;
  }
  return out.filter(Boolean);
}

/** What stands at the top level of a file, in order: { kind, names, text (without `export`), code, line, exported, module }. */
function statementsOf(source, file) {
  const { code, problem } = codeOf(source);
  if (problem) throw new Error(`${file}: ${problem}`);
  const out = [];
  for (let at = 0; ; ) {
    while (at < code.length && /[\s;]/.test(code[at])) at++;
    if (at >= code.length) return out;
    // To the bracket that closes the body of a function, class or block; else to the semicolon.
    const body = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|if|for|while|try|switch|\{)(?![\w$])/.test(code.slice(at, at + 40));
    let to = at;
    for (;;) {
      if ("([{".includes(code[to])) {
        const brace = code[to] === "{";
        to = closing(code, to) + 1;
        if (body && brace && !/^\s*(?:else|catch|finally)(?![\w$])/.test(code.slice(to, to + 40))) break;
      } else if (to >= code.length || (!body && code[to] === ";")) break;
      else to++;
    }
    if (!body) to = Math.min(to + 1, code.length);
    const lead = /^export\s+(?:default\s+)?(?=(?:async\s+)?(?:function|class|const|let|var)(?![\w$]))/.exec(code.slice(at, at + 60))?.[0].length ?? 0;
    const one = { file, exported: lead > 0, text: source.slice(at + lead, to), code: code.slice(at + lead, to), line: source.slice(0, at).split("\n").length, names: [], kind: "statement" };
    const [, kind] = /^(?:async\s+)?(function|class|const|let|var|import|export)(?![\w$(.])/.exec(one.code) ?? [];
    if (kind) one.kind = kind;
    if (kind === "function" || kind === "class") one.names = [/^(?:async\s+)?(?:function\s*\*?|class)\s+([\w$]+)/.exec(one.code)[1]];
    if (["const", "let", "var"].includes(kind)) {
      const list = one.code.slice(kind.length).replace(/;\s*$/, "");
      one.names = parts(list, list).map((part) => /^[\w$]+/.exec(part)?.[0] ?? part);
    }
    if (kind === "import") one.module = /(["'])([^"']+)\1\s*;?$/.exec(one.text)?.[2];
    out.push(one);
    at = to;
  }
}

/** [name there, name here] of an import, or of `export { … }`. */
const listed = (one) => {
  const inside = /\{([^}]*)\}/.exec(one.code)?.[1];
  return inside === undefined ? [] : parts(inside, inside).map((part) => part.split(/\s+as\s+/)).map(([there, here = there]) => [there, here]);
};
const putOf = (name) => `put${name[0].toUpperCase()}${name.slice(1)}`;
const HANDED = /^const (connect[A-Z]\w*) = \(page\) => \(\{([^}]*)\} = page\);?$/;
const words = (list) => parts(list, list);

/** Does the `=` after the name at `at` give a variable of its own its first value (const a = 1, (a = 1) => …, { a = 1 } = …)? */
function isOwnName(code, at) {
  if (/(?:const|let|var)\s[^;]*$/.test(code.slice(Math.max(0, code.lastIndexOf(";", at)), at)) && !/[{(]\s*$|=>\s*$/.test(code.slice(0, at))) return true;
  let open = at - 1;
  for (let depth = 0; open >= 0 && !(depth === 0 && "([{".includes(code[open])); open--) depth += ")]}".includes(code[open]) ? 1 : "([{".includes(code[open]) ? -1 : 0;
  if (open < 0) return false;
  const end = closing(code, open);
  if (code[open] === "(") return /^\s*(?:=>|\{)/.test(code.slice(end + 1, end + 20));
  return code[open] === "{" && !code.slice(open, end).includes(";") && /^\s*[=),}\]]/.test(code.slice(end + 1, end + 20));
}

/** What is wrong between the files (name -> source): lists, by kind. */
function between(files) {
  const read = new Map([...files].map(([file, source]) => [file, statementsOf(source, file)]));
  const declared = new Map([...read].map(([file, all]) => [file, new Map(all.filter((one) => one.kind !== "import").flatMap((one) => one.names.map((name) => [name, one])))]));
  const handed = [];
  const assigned = [];
  const missing = [];
  for (const [file, all] of read) {
    for (const one of all) {
      // What a module gets of app.js, and what app.js gives it.
      const [, connect, list] = HANDED.exec(one.text) ?? [];
      if (connect) {
        const wants = words(list);
        const own = all.find((other) => other.kind === "let" && other.names.join() === wants.join());
        if (!own) handed.push(`${file}: ${connect} takes other names than one "let" of the module declares`);
        const calls = (read.get("app.js") ?? []).filter((other) => other.text.startsWith(`${connect}(`));
        const gives = calls.length === 1 ? words(/\(\{([^}]*)\}\)/.exec(calls[0].text)?.[1] ?? "") : [];
        if (calls.length !== 1) handed.push(`app.js calls ${connect}() ${calls.length} times, not once`);
        else if (gives.join() !== wants.join()) handed.push(`app.js gives ${connect}() other names than it takes: ${[...wants.filter((name) => !gives.includes(name)), ...gives.filter((name) => !wants.includes(name))].join(", ") || "another order"}`);
        for (const name of gives) {
          const there = declared.get("app.js").get(name);
          if (!there) handed.push(`app.js gives ${connect}() ${name}, which it does not declare`);
          else if (there.kind === "let" || there.kind === "var") handed.push(`app.js gives ${connect}() ${name}, a variable that is set again: the module would keep its first value`);
        }
      }
      if (one.kind !== "import") continue;
      // What a file imports of another: exported there, and not set here.
      const other = one.module?.replace(/^\.\//, "");
      const [target, targetOnes] = [declared.get(other), read.get(other)];
      if (!target) continue;
      const offered = new Set([...target].filter(([, there]) => there.exported).map(([name]) => name).concat(targetOnes.filter((x) => x.kind === "export").flatMap((x) => listed(x).map(([, name]) => name))));
      for (const [there, here] of listed(one)) {
        if (!offered.has(there)) missing.push(`${file} imports ${there}, which ${other} does not export`);
        const name = here.replace(/\$/g, "\\$&");
        const sets = new RegExp(`(?<![\\w$.])(?:${name}\\s*(?:=(?![=>])|(?:[-+*/%&|^]|\\*\\*|&&|\\|\\||\\?\\?|<<|>>>?)=(?!=)|\\+\\+|--)|(?:\\+\\+|--)\\s*${name}(?![\\w$]))`, "g");
        for (const x of all) {
          for (const m of x.code.matchAll(sets)) {
            if (/=$/.test(m[0]) && isOwnName(x.code, m.index)) continue;
            if (new RegExp(`(?:let|var)\\s[^;]*(?<![\\w$.])${name}(?![\\w$])`).test(x.code)) continue; // (a variable of the function has the name)
            assigned.push(`${file}:${x.line + x.code.slice(0, m.index).split("\n").length - 1} sets ${here}, which it imports from ${other}: use ${putOf(there)}()`);
          }
        }
      }
    }
  }
  return { handed, assigned, missing };
}

/** The text of a statement with every put…(…) written as the assignment it stands for, as `was` has it. */
function undone(text, was, names) {
  for (;;) {
    const { code } = codeOf(text);
    // The innermost first.
    const calls = [...code.matchAll(/(?<![\w$.])put([A-Z]\w*)\(/g)].filter((m) => names.has(m[1][0].toLowerCase() + m[1].slice(1)));
    if (!calls.length) return text;
    const m = calls.at(-1);
    const name = m[1][0].toLowerCase() + m[1].slice(1);
    const end = closing(code, m.index + m[0].length - 1);
    const value = text.slice(m.index + m[0].length, end);
    const step = new RegExp(`^${name} ([-+]|\\?\\?) ([\\s\\S]*)$`).exec(value);
    const forms = [];
    if (step) {
      const [, sign, by] = step;
      if (by === "1") forms.push(`${name}${sign}${sign}`);
      if (sign === "??" || /^[\w$.]+(?:\([^()]*\))?$/.test(by)) forms.push(`${name} ${sign}= ${by}`);
      if (by.startsWith("(") && closing(codeOf(by).code, 0) === by.length - 1) forms.push(`${name} ${sign}= ${by.slice(1, -1)}`);
    }
    const form = forms.find((one) => was.includes(one)) ?? `${name} = ${value}`;
    text = text.slice(0, m.index) + form + text.slice(end + 1);
  }
}

/** What differs between the old app.js and the files it is in now: lists, by kind; `same` and `called`: how many are there letter for letter, and but for put…(). */
function compared(old, files, { byHand = byHandAndWords(), since = SINCE } = {}) {
  const before = statementsOf(old, "the old app.js").filter((one) => one.kind !== "import");
  const now = [...files].flatMap(([file, source]) => statementsOf(source, file)).filter((one) => one.kind !== "import");
  const variables = new Set(before.filter((one) => one.kind === "let").flatMap((one) => one.names));
  const wrong = { gone: [], twice: [], other: [], added: [], unused: [] };
  const left = new Set(now);
  const counts = { same: 0, called: 0, moved: 0 };
  const named = new Set();
  for (const one of before) {
    const what = one.names.join(", ") || one.text.slice(0, 60);
    const found = now.filter((x) => (one.names.length ? x.names.some((name) => one.names.includes(name)) && !isHanded(x, now) : !x.names.length && x.text === one.text));
    for (const x of found) left.delete(x);
    if (!found.length) wrong.gone.push(`${what} (line ${one.line})`);
    if (found.length > 1) wrong.twice.push(`${what}: ${found.map((x) => `${x.file}:${x.line}`).join(" and ")}`);
    if (found.length !== 1) continue;
    const [x] = found;
    if (x.file !== "app.js") counts.moved++;
    if (x.text === one.text) {
      counts.same++;
      continue;
    }
    if (since[what]) {
      named.add(what);
      for (const [a, b] of byHand[what] ?? []) if (one.text.split(a).length !== 2 || x.text.split(b).length !== 2) wrong.other.push(`${what}: not what is said to be written by hand`);
      continue;
    }
    let was = one.text;
    let is = x.text;
    for (const [a, b] of byHand[what] ?? []) {
      named.add(what);
      if (was.split(a).length !== 2 || is.split(b).length !== 2) wrong.other.push(`${what}: not what is said to be written by hand`);
      was = was.replace(a, () => "(by hand)");
      is = is.replace(b, () => "(by hand)");
    }
    if (undone(is, was, variables) === was) counts.called++;
    else {
      const [p, q] = [was.split("\n"), undone(is, was, variables).split("\n")];
      const k = p.findIndex((line, n) => line !== q[n]);
      wrong.other.push(`${what} (${x.file}:${x.line + k}): "${(q[k] ?? "").trim().slice(0, 90)}", was "${(p[k] ?? "").trim().slice(0, 90)}"`);
    }
  }
  // What is there beside it: the put…() of the variables, and what is handed over.
  for (const x of left) {
    const put = /^const (put\w+) = \(value\) => \(([\w$]+) = value\);$/.exec(x.text);
    if (put && variables.has(put[2]) && put[1] === putOf(put[2])) continue;
    if (HANDED.test(x.text) || isHanded(x, now) || /^connect[A-Z]\w*\(/.test(x.text)) continue;
    if (since[x.names[0]]) {
      named.add(x.names[0]);
      continue;
    }
    wrong.added.push(`${x.file}:${x.line} ${x.text.slice(0, 80).split("\n")[0]}`);
  }
  for (const what of [...Object.keys(byHand), ...Object.keys(since)]) if (!named.has(what)) wrong.unused.push(what);
  return { ...wrong, counts };
}
/** Is this the `let` of a module for what app.js hands it? */
const isHanded = (one, all) => one.kind === "let" && all.some((x) => x.file === one.file && HANDED.exec(x.text) && words(HANDED.exec(x.text)[2]).join() === one.names.join());

const web = new Map(readdirSync(`${root}web`).filter((name) => name.endsWith(".js")).sort().map((name) => [name, readFileSync(`${root}web/${name}`, "utf8")]));

console.log("The page and its modules");
const found = between(web);
check("what app.js hands to its modules is what they take, and nothing that is set again", found.handed);
check("no file sets a variable that it imports", found.assigned);
check("what a file imports from another is exported there", found.missing);

console.log("\nEach fault is found");
{
  const old = 'import { a } from "./a.js";\nlet n = 0; // one\nconst add = (on) => {\n  n += on ? 1 : -1;\n};\nfunction twice(x) {\n  n++;\n  return `${x}) ${n}`;\n}\nadd(true);\nstart(n);\n';
  const app = 'import { a } from "./a.js";\nimport { connectB, n, putN, twice } from "./b.js";\nconst add = (on) => {\n  putN(n + (on ? 1 : -1));\n};\nconnectB({ add });\nadd(true);\nstart(n);\n';
  const b = 'let add;\nexport const connectB = (page) => ({ add } = page);\nexport let n = 0; // one\nexport function twice(x) {\n  putN(n + 1);\n  return `${x}) ${n}`;\n}\nexport const putN = (value) => (n = value);\n';
  const files = (change = {}) => new Map(Object.entries({ "a.js": "export const a = 1;\n", "app.js": app, "b.js": b, ...change }));
  const moved = (change, was = old) => {
    const all = files(change);
    all.delete("a.js");
    const { counts, ...wrong } = compared(was, all, { byHand: {}, since: {} });
    return Object.keys(wrong).filter((kind) => wrong[kind].length).join();
  };
  const holds = (change) => {
    const wrong = between(files(change));
    return Object.keys(wrong).filter((kind) => wrong[kind].length).join();
  };
  for (const [what, got, want] of [
    ["(nothing, when code was only moved)", `${moved()}${holds()}`, ""],
    ["one character", moved({ "b.js": b.replace("${x}) ", "${x}( ") }), "other"],
    ["the brackets that a sum needs", moved({ "app.js": app.replace("(on ? 1 : -1)", "on ? 1 : -1") }), "other"],
    ["(nothing, when a ??= became a put…())", moved({ "b.js": b.replace("putN(n + 1)", "putN(n ?? { a: 1 })") }, old.replace("n++", "n ??= { a: 1 }")), ""],
    ["another number put", moved({ "b.js": b.replace("putN(n + 1)", "putN(n + 2)") }), "other"],
    ["a declaration left behind", moved({ "app.js": app.replace("connectB({", "let n = 0;\nconnectB({") }), "twice"],
    ["a declaration lost", moved({ "b.js": b.replace(/export function[\s\S]*?\n\}\n/, "") }), "gone"],
    ["a line of the start lost", moved({ "app.js": app.replace("add(true);\n", "") }), "gone"],
    ["a line added", moved({ "app.js": app.replace("add(true);\n", "add(true);\nadd(false);\n") }), "added"],
    ["a variable handed over", holds({ "app.js": app.replace("connectB({", "let add = 1;\nconnectB({").replace(/const add = [\s\S]*?\n\};\n/, "") }), "handed"],
    ["a name that is not handed over", holds({ "app.js": app.replace("{ add }", "{ }") }), "handed"],
    ["a module that is never connected", holds({ "app.js": app.replace("connectB({ add });\n", "") }), "handed"],
    ["an import set", holds({ "app.js": app.replace("putN(n + (on ? 1 : -1))", "n += on ? 1 : -1") }), "assigned"],
    ["an import set in a block of one line", holds({ "app.js": app.replace("add(true);", "if (add) { n = 2; }") }), "assigned"],
    ["(nothing, for a variable of the same name)", holds({ "app.js": app.replace("add(true);", "const f = ({ n = 1 }) => n, g = (n = 2) => n, h = () => { const a = 1, n = 2; return a + n; };") }), ""],
    ["an import counted up", holds({ "app.js": app.replace("putN(n + (on ? 1 : -1))", "n++") }), "assigned"],
    ["an import that is not exported", holds({ "b.js": b.replace("export function", "function") }), "missing"],
  ]) check(`  ${what}`, got === want ? [] : [`got "${got}", want "${want}"`]);
}

if (from) {
  console.log(`\nweb/app.js of ${from}, and where it is now`);
  const old = execFileSync("git", ["show", `${from}:web/app.js`], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  const { counts, ...wrong } = compared(old, new Map(PARTS.filter((name) => existsSync(`${root}web/${name}`)).map((name) => [name, web.get(name)])));
  check("every declaration, and every line that runs at the start, is there", wrong.gone);
  check("... once", wrong.twice);
  check("... and the same, but for the put…() of another module's variables", wrong.other);
  check("there is nothing else but these put…() and what is handed over", wrong.added);
  check("the list of what was written by hand names nothing that is not so", wrong.unused);
  console.log(`     ${counts.same} letter for letter, ${counts.called} but for put…(), ${Object.keys(BY_HAND).length} also by hand, ${Object.keys(WORDS).length} with other words, ${Object.keys(SINCE).length} changed since; ${counts.moved} moved out of app.js`);
}

console.log(failures ? `\n${failures} check(s) FAILED.` : "\nMoved code: all checks passed.");
process.exit(failures ? 1 : 0);

// The Calibration and test card: choose the split of the study on screen with
// Kennard–Stone or DUPLEX (pw.selectSamples, through the page: host.select),
// preview it on the page's PCA scores, then apply it (host.apply), which logs
// it, signs it and refits; or go back to the file's roles (host.restore).
// The card holds no state of its own beyond the proposal on screen: app.js
// decides whether a split may be applied (see its split section).

import { greatest, least } from "./fit-core.js";
import { marker, padded, readTheme } from "./plot.js";

const $ = (id) => document.getElementById(id);
const METHODS = { duplex: "DUPLEX", "kennard-stone": "Kennard–Stone" };

function element(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key in node && !key.startsWith("aria") && key !== "role") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

const check = (id, text, checked = false) => element("label", { class: "check split-option", for: id }, [element("input", { type: "checkbox", id, checked }), ` ${text}`]);

function build(body) {
  const option = (value, text) => element("option", { value, text });
  body.replaceChildren(
    element("p", { class: "hint", id: "split-intro" }),
    element("div", { id: "split-gate", hidden: true }, [element("p", { class: "split-warning", id: "split-gate-text" }), check("split-replace", "Replace the file's split")]),
    element("div", { class: "split-controls", id: "split-controls" }, [
      element("label", { class: "split-field", for: "split-method" }, [
        "Method",
        element("select", { id: "split-method", "aria-label": "Selection method" }, [option("duplex", "DUPLEX"), option("kennard-stone", "Kennard–Stone")]),
      ]),
      element("label", { class: "split-field", for: "split-test" }, [
        "Test rows",
        element("input", { type: "number", id: "split-test", min: "1", step: "1", inputMode: "numeric", "aria-label": "Number of test rows" }),
      ]),
      element("span", { class: "hint", id: "split-fraction" }),
      element("label", { class: "split-field", for: "split-space" }, [
        "Distances on",
        element("select", { id: "split-space", "aria-label": "What the distances are measured on" }, [option("file", ""), option("model", ""), option("scores", "")]),
      ]),
      element("span", { class: "hint", id: "split-space-model" }),
      element("label", { class: "split-field", for: "split-components", id: "split-components-field" }, [
        "Components",
        element("input", { type: "number", id: "split-components", min: "1", max: "20", step: "1", value: "5", inputMode: "numeric", "aria-label": "PCA components for the scores" }),
      ]),
      element("label", { class: "split-field", for: "split-solver", id: "split-solver-field" }, [
        "PCA",
        element("select", { id: "split-solver", "aria-label": "PCA solver" }, [option("auto", "auto solver"), option("full", "full SVD")]),
      ]),
      check("split-scale", "Scale each variable"),
      element("button", { type: "button", id: "split-preview", text: "Preview" }),
      // (What Preview brings stands far below, after the rules. Its place is kept, so that it moves nothing.)
      element("button", { type: "button", id: "split-see", class: "unseen", text: "See the proposal" }),
    ]),
    element("p", {
      class: "hint",
      id: "split-xonly",
      text:
        "Both methods use the spectra only (or their PCA scores): Euclidean distances after centring on the candidates' mean; the reference values play no part. " +
        "Kennard–Stone starts from the two most distant rows and adds the row farthest from those chosen; DUPLEX picks calibration and test rows in turn, so both span the data. " +
        "Excluded calibration rows are not candidates: they stay calibration, and excluded.",
    }),
    element("p", {
      class: "split-warning",
      id: "split-first",
      text:
        "Choose the method and the number of test rows before looking at the model's residuals, and apply the first split you preview: every row's cross-validation residual is on screen, so a split chosen by comparing previews is not an independent test. " +
        "Every distinct split previewed is counted, and the count goes into the log of the split applied.",
    }),
    element("p", { class: "hint", id: "split-previewed", "aria-live": "polite" }),
    element("p", { class: "split-warning", id: "split-file-blind", hidden: true }),
    element("div", { id: "split-proposal", tabIndex: -1, hidden: true }, [
      element("p", { id: "split-from" }),
      element("canvas", { class: "split-plot", id: "split-plot", role: "img", "aria-label": "PCA scores of every row, marked by the proposed role" }),
      element("p", { id: "split-counts", "aria-live": "polite" }),
      element("p", { class: "split-warning", id: "split-warnings", hidden: true }),
      element("details", { class: "split-ids", id: "split-ids" }, [element("summary", { id: "split-ids-title", text: "Test rows" }), element("p", { id: "split-test-ids" })]),
      check("split-blind", "Keep the new test set blind (its results hidden until you lock a model)", true),
    ]),
    element("label", { class: "split-field", for: "split-reason", id: "split-reason-field", hidden: true }, [
      "Reason (optional)",
      element("input", { type: "text", id: "split-reason", maxLength: 200, "aria-label": "Reason for the change of split (optional)" }),
    ]),
    // Asked before Apply or Restore, once test results have been seen.
    element("div", { class: "split-warning", id: "split-seen", hidden: true }, [
      element("p", { id: "split-seen-text" }),
      check("split-confirm", "Record that I change the split after an earlier split or after seeing test results"),
    ]),
    element("p", { class: "row", id: "split-actions", hidden: true }, [
      element("button", { type: "button", id: "split-apply", text: "Apply this split", hidden: true }),
      element("button", { type: "button", id: "split-restore", text: "Restore the file's roles", hidden: true }),
    ]),
    element("p", { class: "code-status", id: "split-status", "aria-live": "polite" }),
  );
}

export function attachSplitCard(host) {
  build($("split-body"));
  // Distances on the spectra as the model sees them, by default (raw NIR spectra are dominated by baseline and scatter).
  $("split-space").value = "model";
  let proposal = null; // { def, warnings, file, stamp }
  let studyKey = null;
  let computing = false;

  const now = () => host.now();
  /** What a proposal depends on: the study, the exclusions and (for the model's spectra) the model's window and chain. */
  const stampOf = (s) => JSON.stringify([s.key, s.excluded]);
  const candidates = (s) => s.file.rows - s.excluded.length;
  const gateNeeded = (s) => !s.split && s.file.test > 0;

  function defaults(s) {
    const n = candidates(s);
    const test = s.split ? s.split.testIds.length : s.file.test || Math.max(1, Math.round(0.25 * n));
    $("split-test").value = String(Math.min(test, Math.max(1, n - s.minCalibration)));
    $("split-replace").checked = false;
    $("split-confirm").checked = false;
    $("split-blind").checked = true;
    $("split-reason").value = "";
  }

  function readDef(s) {
    const space = $("split-space").value;
    const testCount = Math.round(Number($("split-test").value));
    const n = candidates(s);
    if (!Number.isInteger(testCount) || testCount < 1 || testCount > n - 1) return { error: `Choose between 1 and ${n - 1} test rows (${n} candidates).` };
    if (n - testCount < s.minCalibration) return { error: `${n - testCount} calibration rows would be too few: the cross-validation needs at least ${s.minCalibration}.` };
    const def = { method: $("split-method").value, space, count: n - testCount, notCandidates: s.excluded.slice(), scale: $("split-scale").checked };
    if (space !== "file" && s.recipe) return { error: "The model on screen uses the steps of a recipe. Measure the distances on the spectra as in the file, or use the preprocessing controls instead." };
    if (space !== "file") Object.assign(def, { preprocess: s.model.preprocess, from: s.model.from, to: s.model.to, ranges: s.model.ranges });
    if (space === "scores") {
      const components = Math.round(Number($("split-components").value));
      if (!Number.isInteger(components) || components < 1 || components > 20) return { error: "Choose between 1 and 20 components." };
      Object.assign(def, { components, solver: $("split-solver").value });
    }
    return { def };
  }

  function setStatus(text, ok = null) {
    const status = $("split-status");
    status.textContent = text;
    status.className = `code-status${ok === null ? "" : ok ? " ok" : " fail"}`;
  }

  function draw() {
    const canvas = $("split-plot");
    const scores = host.scores();
    if (!proposal || !scores || $("split-proposal").hidden) return;
    const width = canvas.clientWidth || 480;
    const height = canvas.clientHeight || 220;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const theme = readTheme(canvas);
    ctx.clearRect(0, 0, width, height);
    const pts = scores.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (!pts.length) return;
    const [x0, x1] = padded(least(pts.map((p) => p.x)), greatest(pts.map((p) => p.x)));
    const [y0, y1] = padded(least(pts.map((p) => p.y)), greatest(pts.map((p) => p.y)));
    const m = { l: 34, r: 8, t: 8, b: 26 };
    const sx = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * (width - m.l - m.r);
    const sy = (v) => height - m.b - ((v - y0) / (y1 - y0 || 1)) * (height - m.t - m.b);
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(m.l + 0.5, m.t + 0.5, width - m.l - m.r, height - m.t - m.b);
    ctx.beginPath();
    if (x0 < 0 && x1 > 0) (ctx.moveTo(Math.round(sx(0)) + 0.5, m.t), ctx.lineTo(Math.round(sx(0)) + 0.5, height - m.b));
    if (y0 < 0 && y1 > 0) (ctx.moveTo(m.l, Math.round(sy(0)) + 0.5), ctx.lineTo(width - m.r, Math.round(sy(0)) + 0.5));
    ctx.stroke();
    ctx.fillStyle = theme.ink2;
    ctx.font = `12px ${theme.font}`;
    ctx.fillText(`PC${scores.pcX}`, width - m.r - 30, height - 8);
    ctx.save();
    ctx.translate(12, m.t + 30);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(`PC${scores.pcY}`, -30, 0);
    ctx.restore();
    const test = new Set(proposal.def.testIds);
    const out = new Set(proposal.def.notCandidates);
    // Calibration first, then excluded (hollow), then test on top.
    for (const p of pts) if (!test.has(p.id) && !out.has(p.id)) marker(ctx, "circle", sx(p.x), sy(p.y), 4, theme.series1, theme.surface);
    for (const p of pts) {
      if (!out.has(p.id)) continue;
      ctx.beginPath();
      ctx.arc(sx(p.x), sy(p.y), 4, 0, 2 * Math.PI);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = theme.ink2;
      ctx.stroke();
    }
    for (const p of pts) if (test.has(p.id)) marker(ctx, "diamond", sx(p.x), sy(p.y), 4.5, theme.series2, theme.surface);
  }

  function showProposal(s) {
    const box = $("split-proposal");
    box.hidden = !proposal;
    $("split-see").classList.toggle("unseen", !proposal);
    if (!proposal) return;
    const { def } = proposal;
    const nTest = def.testIds.length;
    $("split-from").textContent = proposal.file
      ? `The split saved in ${proposal.file}, given again by selectSamples here: ${host.words(def)}.`
      : `Proposed: ${host.words(def)}.`;
    $("split-counts").textContent =
      `● calibration ${def.count + def.notCandidates.length}${def.notCandidates.length ? ` (${def.notCandidates.length} excluded, not candidates: ○)` : ""}, ◆ test ${nTest}; ` +
      `now ${s.split ? `${s.file.rows - s.split.testIds.length} calibration and ${s.split.testIds.length} test (a split chosen here)` : `${s.file.cal} calibration and ${s.file.test} test (the file's roles)`}. ` +
      `Plotted on the page's PCA scores (the Scores plot's components) of the model on screen.`;
    const warnings = $("split-warnings");
    warnings.hidden = !proposal.warnings.length;
    warnings.textContent = proposal.warnings.join(" ");
    $("split-ids-title").textContent = `Test rows (${nTest})`;
    $("split-test-ids").textContent = def.testIds.join(", ");
    requestAnimationFrame(draw);
  }

  function refresh() {
    const s = now();
    if (s.key !== studyKey) {
      studyKey = s.key;
      proposal = null;
      setStatus(""); // (it was of the study before)
      defaults(s);
    }
    if (proposal && proposal.stamp !== (proposal.file ? s.key : stampOf(s))) {
      proposal = null;
      setStatus("The study or its exclusions changed since the preview; preview again.");
    }
    const n = candidates(s);
    $("split-intro").textContent = s.split
      ? `Choose another split, or restore the file's roles. Each split is a study of its own here, with its own blind-mode and curation logs.`
      : s.file.test
        ? `The file gives its own roles: ${s.file.cal} calibration, ${s.file.test} test.`
        : `The file assigns no test set: all ${s.file.cal} ${s.nouns} are calibration, and only cross-validation judges the model. Choose a test set from the spectra: ${n} candidates${s.excluded.length ? ` (${s.excluded.length} excluded left out)` : ""}. ` +
          `Every reference value of this file has been on screen as calibration; blind mode then hides the new test set's results (RMSEP), not values never seen.`;
    const gate = gateNeeded(s);
    $("split-gate").hidden = !gate;
    $("split-gate-text").textContent = gate
      ? `${s.bundled ? "Beer's roles are the published split of Appendix A2, which the page reproduces exactly. " : ""}A split chosen here replaces the file's for this page: a study of its own, with its own logs, whose test error is not comparable with the file's. ` +
        `The file and its logs stay as they are, and Restore the file's roles comes back to them.`
      : "";
    const locked = gate && !$("split-replace").checked;
    for (const id of ["split-method", "split-test", "split-space", "split-components", "split-solver", "split-scale", "split-preview"]) $(id).disabled = locked || computing;
    const space = $("split-space");
    space.options[0].textContent = `the spectra as in the file (${s.file.cols} variables)`;
    space.options[1].textContent = "the spectra as the model sees them";
    space.options[2].textContent = "their PCA scores";
    // Beside the select, where it wraps: in the choice it was cut off on an iPad in portrait.
    $("split-space-model").textContent = space.value === "file" ? "" : `The model sees: ${s.model.text}.`;
    $("split-components-field").hidden = space.value !== "scores";
    $("split-solver-field").hidden = space.value !== "scores";
    const testCount = Math.round(Number($("split-test").value));
    $("split-fraction").textContent = Number.isFinite(testCount) && n ? `of ${n} candidates (${((100 * testCount) / n).toFixed(0)} %)` : "";
    $("split-apply").hidden = !proposal;
    $("split-restore").hidden = !s.split;
    $("split-actions").hidden = !proposal && !s.split;
    $("split-reason-field").hidden = !proposal && !s.split;
    // Test results seen: a change of split only with the person's confirmation, on the record.
    const seenBlock = s.seen && (Boolean(proposal) || Boolean(s.split));
    $("split-seen").hidden = !seenBlock;
    $("split-seen-text").textContent =
      (s.seenTrue
        ? "Test results of this file have been seen in this browser (on screen, here or in another tab, or in a blind-mode log of the file or one of its splits). " +
          "Choosing the split again after seeing them flatters the model. It can still be done, on the record: the split's logs mark it as changed after test results were seen, and the page says so in red."
        : "A split of this file was chosen here before, so its test results may have been seen. Choosing again can still be done, on the record: " +
          "the split's log marks it as chosen again after an earlier split, and the page says so in red.");
    $("split-previewed").textContent = s.previewed ? `${s.previewed} distinct split${s.previewed > 1 ? "s" : ""} of this file previewed in this browser so far.` : "";
    const fileBlind = $("split-file-blind");
    fileBlind.hidden = !s.fileBlind;
    fileBlind.textContent = s.fileBlind
      ? "The file's own test set is blind. A split shows the references of its test rows (those it makes calibration, at once), so it is not applied until you lock and show test results, or switch blind mode off, with the file's roles (the file's blind-mode log records that)."
      : "";
    if (!seenBlock) $("split-confirm").checked = false;
    const confirmed = !s.seen || $("split-confirm").checked;
    $("split-apply").disabled = !proposal || locked || !confirmed || !s.ready || computing || s.fileBlind;
    $("split-restore").disabled = !confirmed || !s.leavable || computing;
    showProposal(s);
  }

  async function preview() {
    const s = now();
    const { def, error } = readDef(s);
    proposal = null;
    if (error) {
      setStatus(error, false);
      refresh();
      return;
    }
    computing = true;
    setStatus("Selecting…");
    refresh();
    try {
      const out = await host.select(def);
      host.previewed(out.testIds);
      proposal = { def: { ...def, testIds: out.testIds }, warnings: out.warnings ?? [], file: null, stamp: stampOf(s) };
      setStatus("");
    } catch (error) {
      setStatus(`selectSamples refused: ${error.code ? `${error.code}: ` : ""}${error.message}`, false);
    } finally {
      computing = false;
      refresh();
    }
  }

  /** The split of a saved analysis, offered once selectSamples gives its test ids again here. */
  async function propose(split, fileName) {
    const s = now();
    computing = true;
    setStatus(`Checking the split saved in ${fileName}…`);
    refresh();
    try {
      $("split-method").value = split.method;
      $("split-space").value = split.space;
      $("split-test").value = String(split.testIds.length);
      $("split-scale").checked = split.scale;
      if (split.space === "scores") {
        $("split-components").value = String(split.components);
        $("split-solver").value = split.solver;
      }
      const out = await host.select(split);
      if (JSON.stringify(out.testIds) !== JSON.stringify(split.testIds)) {
        setStatus(`The split saved in ${fileName} is not what selectSamples gives here with its options, so it is not offered.`, false);
        return;
      }
      host.previewed(split.testIds);
      proposal = { def: split, warnings: out.warnings ?? [], file: fileName, stamp: s.key };
      setStatus(`The split saved in ${fileName} is offered below${gateNeeded(s) ? " (tick Replace the file's split first)" : ""}.`);
    } catch (error) {
      setStatus(`The split saved in ${fileName} could not be checked: ${error.code ? `${error.code}: ` : ""}${error.message}`, false);
    } finally {
      computing = false;
      refresh();
    }
  }

  async function act(run) {
    computing = true;
    refresh();
    let outcome;
    try {
      // (`said`: once the change is stored, before its fit. The page has refreshed the card by then, without the proposal.)
      outcome = await run((message) => setStatus(message, true));
    } catch (error) {
      outcome = { ok: false, message: `Failed: ${error.message}` };
    } finally {
      computing = false;
    }
    if (outcome.ok) proposal = null;
    refresh();
    setStatus(outcome.message, outcome.ok);
  }

  $("split-preview").addEventListener("click", preview);
  $("split-see").addEventListener("click", () => {
    delete document.documentElement.dataset.message; // (in stages: the line that sent the person here would lie over Apply)
    host.bringUp($("split-proposal"));
  });
  $("split-apply").addEventListener("click", () => {
    if (!proposal) return;
    const { def, file } = proposal;
    const [blind, reason, confirmSeen] = [$("split-blind").checked, $("split-reason").value, $("split-confirm").checked];
    act((said) => host.apply(def, { blind, reason, confirmSeen, file, said }));
  });
  $("split-restore").addEventListener("click", () => act((said) => host.restore({ reason: $("split-reason").value, confirmSeen: $("split-confirm").checked, said })));
  for (const id of ["split-method", "split-test", "split-space", "split-components", "split-solver", "split-scale"]) {
    $(id).addEventListener("change", () => {
      // Another choice: the proposal on screen no longer answers it.
      if (proposal && !proposal.file) proposal = null;
      refresh();
    });
  }
  for (const id of ["split-replace", "split-confirm"]) $(id).addEventListener("change", refresh);
  window.addEventListener("resize", () => requestAnimationFrame(draw));
  refresh();

  return {
    refresh,
    propose,
    inspect: () => ({
      proposal: proposal && { ...proposal.def, warnings: proposal.warnings.slice(), file: proposal.file },
      gate: gateNeeded(now()),
      seenBlock: !$("split-seen").hidden,
      fileBlind: !$("split-file-blind").hidden,
      previewEnabled: !$("split-preview").disabled,
      applyEnabled: !$("split-apply").disabled,
      restoreShown: !$("split-restore").hidden,
      status: $("split-status").textContent,
      text: $("split-body").textContent,
    }),
  };
}

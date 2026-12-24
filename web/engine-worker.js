// The page's numerical worker: runs analysis.js and the WebAssembly engine
// away from the page thread, so the page stays responsive while it computes.
// The page sends the study once, then one request per change of settings,
// each with a revision number; the worker answers every request in order and
// the page drops answers that a newer request has overtaken.

import init, * as wasm from "./pkg/patworks_wasm.js";
import { analyze } from "./analysis.js";

let study = null;
const ready = init();
// The engine's extras module (PLS-DA, the van der Voet rule), loaded the first time a request needs it.
let extra = null;
function loadExtra() {
  extra ??= import("./pkg/patworks_extra.js").then(async (glue) => {
    await glue.default();
    if (glue.sourceId() !== wasm.sourceId()) throw new Error("The engine's extras module comes from another build than its start module; reload the page while online.");
    return glue;
  });
  extra.catch(() => (extra = null));
  return extra;
}

self.onmessage = async ({ data }) => {
  try {
    await ready;
    if (data.type === "study") {
      study = data.study;
      self.postMessage({ type: "ready", engine: wasm.version(), studyKey: data.key ?? null });
      return;
    }
    if (data.type === "test-delay") {
      // For checks (patworksPage.slowWorker): a worker busy for this long.
      const until = performance.now() + data.ms;
      while (performance.now() < until);
      return;
    }
    if (data.type === "analyze") {
      if (!study) throw new Error("The study has not been sent to the worker.");
      // A recipe that the controls cannot show runs through the public API, loaded with the first one.
      const of = study;
      const result = data.settings.recipe ? await (await import("./recipe-fit.js")).analyzeRecipe(wasm, of, data.settings) : analyze(wasm, study, data.settings, data.settings.model === "plsda" || data.settings.numComponents === "vandervoet" ? await loadExtra() : null);
      result.where = "worker";
      self.postMessage({ type: "result", revision: data.revision, result });
    }
  } catch (error) {
    self.postMessage({ type: "error", revision: data?.revision ?? null, message: error?.message ?? String(error) });
  }
};

// The Sample diagnostics card's worker: fits the model on screen through
// patworks.js and runs its diagnostics (in the engine's extras module) away
// from the page, so that a large study never freezes it. The page sends the
// study once, then one request at a time; it ignores answers to requests
// that newer settings overtook, and restarts this worker when one of those
// runs long.

import * as pw from "./patworks.js";
import { computeSampleDiagnostics } from "./sample-diagnostics.js";

const ready = pw.load();
let study = null; // { key, dataset }

self.onmessage = async ({ data }) => {
  try {
    await ready;
    if (data.type === "study") {
      study = { key: data.key, dataset: new pw.Dataset(data.fields) };
      return;
    }
    if (data.type === "compute") {
      if (study?.key !== data.key) throw new Error("The study has not been sent to the diagnostics worker.");
      const out = await computeSampleDiagnostics(pw, study.dataset, data.request);
      self.postMessage({ type: "result", seq: data.seq, out });
    }
  } catch (error) {
    self.postMessage({ type: "error", seq: data?.seq ?? null, message: error?.message ?? String(error), code: error?.code ?? null });
  }
};

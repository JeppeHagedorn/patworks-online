// The Sample diagnostics card's worker: fits the model on screen through
// patworks.js and runs its diagnostics (in the engine's extras module) away
// from the page, so that a large study never freezes it.
//
// It first loads the engine and its extras module and says "ready" (or
// "load-failed", and the page computes on its own). Then the page sends the
// study (while blind, without the test references) and one request at a
// time; it ignores answers to requests that newer settings overtook, and
// restarts this worker when one of those runs long.

import * as pw from "./patworks.js";
import { computeSampleDiagnostics } from "./sample-diagnostics.js";

let study = null; // { key, dataset }
let studyError = null; // why the last study could not be read

const ready = (async () => {
  await pw.load();
  // A call that needs the extras module, so that "ready" means the diagnostics can run.
  await pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6]);
})();
ready.then(
  () => self.postMessage({ type: "ready" }),
  (error) => self.postMessage({ type: "load-failed", message: error?.message ?? String(error) }),
);

self.onmessage = async ({ data }) => {
  try {
    await ready;
    if (data.type === "study") {
      study = null;
      studyError = null;
      try {
        study = { key: data.key, dataset: new pw.Dataset(data.fields) };
      } catch (error) {
        // Said with the next request, which needs it.
        studyError = { key: data.key, message: error?.message ?? String(error) };
      }
      return;
    }
    if (data.type === "compute") {
      if (study?.key !== data.key) {
        throw new Error(studyError?.key === data.key ? `The study could not be read: ${studyError.message}` : "The study has not been sent to the diagnostics worker.");
      }
      // TEST ONLY (tools/check_page.mjs, through the card's
      // __patworksTestOnlyDiagnosticsDelayMs): a slow computation, the worker
      // busy meanwhile. Absent in every request the page makes by itself.
      if (data.request.testDelayMs > 0) {
        const until = Date.now() + data.request.testDelayMs;
        while (Date.now() < until);
      }
      const out = await computeSampleDiagnostics(pw, study.dataset, data.request);
      self.postMessage({ type: "result", seq: data.seq, out });
    }
  } catch (error) {
    self.postMessage({ type: "error", seq: data?.seq ?? null, message: error?.message ?? String(error), code: error?.code ?? null });
  }
};

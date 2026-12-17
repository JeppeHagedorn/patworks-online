// Runs the shared benchmarks (bench-core.js) off the page's thread.
import init, * as wasm from "./pkg/patworks_wasm.js";
import { WORKLOADS, synthetic, runWorkload, checksum } from "./bench-core.js";

self.onmessage = async ({ data: { large } }) => {
  try {
    await init();
    const beer = await (await fetch(new URL("./data/beer.json", import.meta.url))).json();
    for (const workload of WORKLOADS) {
      if (workload.large && !large) continue;
      const data =
        workload.name === "beer"
          ? { X: Float64Array.from(beer.calibration.X.flat()), y: Float64Array.from(beer.calibration.y) }
          : synthetic(workload.n, workload.p);
      const sums = checksum(data);
      runWorkload(wasm, workload, data, {
        onProgress: (name, op, timing) => self.postMessage({ type: "progress", workload: name, n: workload.n, p: workload.p, op, timing, checksum: sums }),
      });
    }
    self.postMessage({ type: "done", engine: wasm.version() });
  } catch (error) {
    self.postMessage({ type: "error", message: String(error?.message ?? error) });
  }
};

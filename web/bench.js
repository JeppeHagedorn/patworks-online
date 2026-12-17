// Benchmark page: runs web/bench-worker.js and shows its medians beside the
// committed reference runs (data/bench-reference.json, by tools/bench_report.mjs).
import { WORKLOADS, OPERATIONS } from "./bench-core.js";

const $ = (id) => document.getElementById(id);
const body = $("table").tBodies[0];
const fmt = (ms) => (ms == null ? "–" : ms < 1 ? ms.toFixed(3) : ms < 10 ? ms.toFixed(2) : ms < 1000 ? ms.toFixed(0) : `${(ms / 1000).toFixed(2)} s`);
let reference = null;
let last = null;
// Results of the run in progress (null when none), shown in place of `last`.
let running = null;

function median(runner, workload, op) {
  const row = runner?.results.find((r) => r.workload === workload);
  return row?.timings[op]?.median ?? null;
}

function render(results = []) {
  body.replaceChildren();
  const shown = WORKLOADS.filter((w) => !w.large || $("large").checked || results.some((r) => r.workload === w.name));
  for (const w of shown) {
    const mine = results.find((r) => r.workload === w.name);
    OPERATIONS.filter((op) => !op.referenceOnly).forEach((op, i) => {
      const tr = body.insertRow();
      tr.insertCell().textContent = i === 0 ? `${w.name} (${w.n} × ${w.p})` : "";
      tr.insertCell().textContent = op.label;
      const here = mine?.timings[op.name];
      const skipped = op.skip?.(w);
      const cell = tr.insertCell();
      cell.textContent = skipped ? "skipped" : here ? fmt(here.median) : "…";
      cell.className = here ? "here" : "pending";
      for (const key of ["wasm-node", "native", "numpy"]) tr.insertCell().textContent = fmt(median(reference?.[key], w.name, op.name));
      const native = median(reference?.native, w.name, op.name);
      tr.insertCell().textContent = here && native ? `${(here.median / native).toFixed(1)}×` : "–";
    });
  }
}

async function loadReference() {
  try {
    reference = await (await fetch("data/bench-reference.json")).json();
    const env = reference.native?.environment;
    $("reference-note").textContent = env
      ? `Reference runs: ${reference.date?.slice(0, 10) ?? "?"}, ${env.cpu}, one thread. NumPy ${reference.numpy?.environment?.numpy ?? "?"}, scikit-learn ${reference.numpy?.environment?.sklearn ?? "?"}; ${reference["wasm-node"]?.environment?.node ?? ""}.`
      : "";
  } catch {
    $("reference-note").textContent = "Reference runs could not be loaded.";
  }
  render(running ?? last?.results);
}

$("run").addEventListener("click", () => {
  $("run").disabled = true;
  $("copy").disabled = true;
  const large = $("large").checked;
  const results = [];
  running = results;
  render(results);
  const worker = new Worker(new URL("./bench-worker.js", import.meta.url), { type: "module" });
  const fail = (message) => {
    $("status").textContent = `Failed: ${message}`;
    $("run").disabled = false;
    running = null;
    worker.terminate();
  };
  // A worker that cannot load (missing file, old browser) never posts.
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message || "the benchmark worker could not start (this browser may not support module workers).");
  };
  const started = performance.now();
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      const value = fmt(data.timing?.median);
      $("status").textContent = `${data.workload}: ${data.op} ${value}${value.endsWith(" s") ? "" : " ms"}`;
      let row = results.find((r) => r.workload === data.workload);
      if (!row) results.push((row = { workload: data.workload, n: data.n, p: data.p, timings: {}, checksum: data.checksum }));
      row.timings[data.op] = data.timing;
      render(results);
    } else if (data.type === "done") {
      last = {
        runner: "wasm-browser",
        engine: data.engine,
        environment: { userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency ?? null, platform: navigator.platform ?? null },
        date: new Date().toISOString(),
        results,
      };
      running = null;
      render(results);
      $("json").textContent = JSON.stringify(last, null, 1);
      $("status").textContent = `Done in ${((performance.now() - started) / 1000).toFixed(0)} s.`;
      $("run").disabled = false;
      $("copy").disabled = false;
      worker.terminate();
    } else if (data.type === "error") {
      fail(data.message);
    }
  };
  worker.postMessage({ large });
  $("status").textContent = "Generating data…";
});

$("copy").addEventListener("click", async () => {
  const text = JSON.stringify(last, null, 1);
  try {
    await navigator.clipboard.writeText(text);
    $("status").textContent = "Copied.";
  } catch {
    $("status").textContent = "Copy failed: select the JSON below instead.";
  }
});
$("large").addEventListener("change", () => render(running ?? last?.results));

loadReference();

#!/usr/bin/env node
// Time the WebAssembly kernels under Node on the shared workloads
// (web/bench-core.js): real beer and synthetic spectra up to 786 x 2729
// (add --large for 2000 x 2000). Prints a table and writes JSON for
// tools/bench_report.mjs.
//
//   node tools/bench_wasm.mjs [--large] [--out bench/results/wasm-node.json]

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import os from "node:os";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { WORKLOADS, OPERATIONS, synthetic, runWorkload, checksum } from "../web/bench-core.js";

const root = new URL("..", import.meta.url);
const bytes = readFileSync(new URL("web/pkg/patworks_wasm_bg.wasm", root));
wasm.initSync({ module: bytes });
const args = process.argv.slice(2);
const large = args.includes("--large");
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;

const beer = JSON.parse(readFileSync(new URL("web/data/beer.json", root), "utf8"));
const dataFor = (w) =>
  w.name === "beer" ? { X: Float64Array.from(beer.calibration.X.flat()), y: Float64Array.from(beer.calibration.y) } : synthetic(w.n, w.p);

const results = [];
const cell = (r) => (r ? (r.median < 10 ? r.median.toFixed(2) : r.median.toFixed(0)).padStart(10) : "skipped".padStart(10));
console.log(`patworks-wasm ${wasm.version()}, ${bytes.length} bytes, Node ${process.version}, ${os.cpus()[0].model}`);
const ops = OPERATIONS.filter((o) => !o.referenceOnly);
console.log(`${"workload".padEnd(12)}${ops.map((o) => o.name.padStart(14)).join("")}   (median ms)`);
for (const workload of WORKLOADS) {
  if (workload.large && !large) continue;
  const data = dataFor(workload);
  const timings = runWorkload(wasm, workload, data);
  results.push({ workload: workload.name, n: workload.n, p: workload.p, timings, checksum: checksum(data) });
  console.log(`${workload.name.padEnd(12)}${ops.map((o) => cell(timings[o.name]).padStart(14)).join("")}`);
}
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        runner: "wasm-node",
        engine: wasm.version(),
        environment: { node: process.version, cpu: os.cpus()[0].model, cores: os.cpus().length, platform: `${os.platform()} ${os.arch()}` },
        date: new Date().toISOString(),
        results,
      },
      null,
      1,
    ),
  );
  console.log(`wrote ${out}`);
}

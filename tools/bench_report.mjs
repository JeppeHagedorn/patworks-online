#!/usr/bin/env node
// Collect bench/results/*.json into the tables of BENCHMARKS.md (between the
// results markers; the prose around them is written by hand) and into
// web/data/bench-reference.json, which bench.html shows beside a device's own
// run. Fails if two runners timed different data (checksums of X and y).
//
//   node tools/bench_report.mjs

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { WORKLOADS, OPERATIONS } from "../web/bench-core.js";

const root = new URL("..", import.meta.url);
const RUNNERS = [
  ["native", "Native Rust"],
  ["wasm-node", "WASM, Node"],
  ["wasm-chromium", "WASM, Chromium"],
  ["numpy", "NumPy / sklearn"],
];
const runs = Object.fromEntries(
  RUNNERS.filter(([key]) => existsSync(new URL(`bench/results/${key}.json`, root))).map(([key]) => [
    key,
    JSON.parse(readFileSync(new URL(`bench/results/${key}.json`, root), "utf8")),
  ]),
);
const row = (key, workload) => runs[key]?.results.find((r) => r.workload === workload);
const median = (key, workload, op) => row(key, workload)?.timings[op]?.median ?? null;

// Same data everywhere: every runner must report the checksum of web/bench-core.js
// ([n, p, sum X, sum y, row-weighted, column-weighted]); sums agree to 1e-9
// relative (summation order differs), n and p exactly.
for (const w of WORKLOADS) {
  const sums = Object.keys(runs)
    .map((key) => [key, row(key, w.name)])
    .filter(([, r]) => r);
  for (const [key, r] of sums) {
    if (!Array.isArray(r.checksum) || r.checksum.length !== 6) throw new Error(`${w.name}: ${key} reports no six-value checksum; rerun it`);
    if (r.checksum[0] !== w.n || r.checksum[1] !== w.p) throw new Error(`${w.name}: ${key} timed ${r.checksum[0]} x ${r.checksum[1]}, not ${w.n} x ${w.p}`);
  }
  const [firstKey, first] = sums[0] ?? [];
  for (const [key, r] of sums.slice(1)) {
    r.checksum.forEach((value, i) => {
      const ref = first.checksum[i];
      if (Math.abs(value - ref) > 1e-9 * Math.max(1, Math.abs(ref))) {
        throw new Error(`${w.name}: ${key} timed different data from ${firstKey} (checksum entry ${i}: ${value} vs ${ref})`);
      }
    });
  }
}

const fmt = (ms) => (ms == null ? "–" : ms < 1 ? ms.toFixed(3) : ms < 10 ? ms.toFixed(2) : ms < 1000 ? ms.toFixed(0) : `${(ms / 1000).toFixed(2)} s`);
const ratio = (a, b) => (a != null && b != null ? `${(a / b).toFixed(1)}×` : "–");
const present = RUNNERS.filter(([key]) => runs[key]);
const lines = [];
for (const w of WORKLOADS) {
  if (!present.some(([key]) => row(key, w.name))) continue;
  lines.push(`#### ${w.name}: ${w.n} × ${w.p}, ${w.source}`, "");
  lines.push(`| Operation | ${present.map(([, label]) => label).join(" | ")} | WASM (Chromium) ÷ native | native ÷ NumPy |`);
  lines.push(`|---|${present.map(() => "--:").join("|")}|--:|--:|`);
  for (const op of OPERATIONS) {
    const cells = present.map(([key]) => fmt(median(key, w.name, op.name)));
    const wasm = median("wasm-chromium", w.name, op.name) ?? median("wasm-node", w.name, op.name);
    lines.push(`| ${op.label} | ${cells.join(" | ")} | ${ratio(wasm, median("native", w.name, op.name))} | ${ratio(median("native", w.name, op.name), median("numpy", w.name, op.name))} |`);
  }
  lines.push("");
}
const env = (key) => runs[key]?.environment ?? {};
lines.push(
  "Machine and versions:",
  "",
  ...present.map(([key, label]) => {
    const e = env(key);
    const details = Object.entries(e)
      .filter(([k]) => !["userAgent", "platform", "cores"].includes(k))
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    return `- ${label}: ${details}${runs[key].engine ? `, engine ${runs[key].engine}` : ""}${runs[key].date ? `, ${runs[key].date.slice(0, 10)}` : ""}`;
  }),
);

const docPath = new URL("BENCHMARKS.md", root);
const doc = readFileSync(docPath, "utf8");
const start = "<!-- results:start (tools/bench_report.mjs) -->";
const end = "<!-- results:end -->";
if (!doc.includes(start) || !doc.includes(end)) throw new Error("BENCHMARKS.md lacks the results markers");
writeFileSync(docPath, `${doc.slice(0, doc.indexOf(start) + start.length)}\n\n${lines.join("\n")}\n\n${doc.slice(doc.indexOf(end))}`);

// Compact copy for the page: medians only.
const compact = { date: runs["wasm-node"]?.date ?? new Date().toISOString() };
for (const [key, run] of Object.entries(runs)) {
  compact[key] = {
    environment: run.environment,
    results: run.results.map((r) => ({
      workload: r.workload,
      timings: Object.fromEntries(Object.entries(r.timings).map(([op, t]) => [op, t && { median: Number(t.median.toPrecision(4)) }])),
    })),
  };
}
writeFileSync(new URL("web/data/bench-reference.json", root), JSON.stringify(compact) + "\n");
console.log(`BENCHMARKS.md and web/data/bench-reference.json from ${Object.keys(runs).join(", ")}`);

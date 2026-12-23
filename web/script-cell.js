// The page side of the script cell: a plain textarea that behaves well on an
// iPad (no autocorrect, 16 px so Safari does not zoom, Tab indents), a fresh
// module Web Worker per run (script-worker.js) so Stop can always end it, and
// rendering of what the script prints, tabulates and plots.

import { Chart, marker, padded, readTheme } from "./plot.js";
import { afterPress, whenReleased } from "./press.js";

const MAX_ENTRIES = 200;

/** Insert text at the cursor and keep the browser's undo history if it can. */
function insertText(textarea, text) {
  textarea.focus();
  if (!document.execCommand?.("insertText", false, text)) textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, "end");
}

function formatCell(value) {
  if (typeof value === "number") return String(value); // full precision
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value).slice(0, 120);
  return String(value);
}

function renderTable(rows, columns, more) {
  const keys = columns ?? [...new Set(rows.flatMap((row) => (row && typeof row === "object" && !Array.isArray(row) ? Object.keys(row) : ["value"])))];
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const key of ["", ...keys]) {
    const th = document.createElement("th");
    th.textContent = key;
    head.append(th);
  }
  const body = table.createTBody();
  rows.forEach((row, i) => {
    const tr = body.insertRow();
    tr.insertCell().textContent = String(i);
    for (const key of keys) {
      const value = row && typeof row === "object" && !Array.isArray(row) ? row[key] : key === "value" ? row : undefined;
      tr.insertCell().textContent = formatCell(value);
    }
  });
  const wrap = document.createElement("div");
  wrap.className = "table-scroll";
  wrap.append(table);
  if (more) {
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = `${more} more rows not shown.`;
    wrap.append(note);
  }
  return wrap;
}

/** Smallest and largest finite value, by a loop: spreading a large array into Math.min overflows the stack. */
function extentOf(arrays) {
  let low = Infinity;
  let high = -Infinity;
  for (const values of arrays) {
    for (const value of values) {
      if (Number.isFinite(value)) {
        if (value < low) low = value;
        if (value > high) high = value;
      }
    }
  }
  return low <= high ? [low, high] : [0, 1];
}

/** A scatter or line plot from a script, drawn with the page's chart code. */
function renderPlot(kind, spec, charts) {
  const wrap = document.createElement("div");
  if (spec.title) {
    const title = document.createElement("p");
    title.className = "plot-title";
    title.textContent = String(spec.title);
    wrap.append(title);
  }
  const x = Array.isArray(spec.x) ? spec.x.map(Number) : [];
  const ys =
    kind === "line"
      ? (Array.isArray(spec.ys) ? spec.ys : Array.isArray(spec.y) ? [spec.y] : []).map((y) => (Array.isArray(y) ? y.map(Number) : []))
      : [Array.isArray(spec.y) ? spec.y.map(Number) : []];
  const names = Array.isArray(spec.names) ? spec.names.map(String) : [];
  if (!x.length || !ys.length || ys.some((y) => y.length !== x.length)) {
    const pre = document.createElement("pre");
    pre.className = "error";
    pre.textContent = `plot.${kind}: x and every y need the same, non-zero length.`;
    return pre;
  }
  if (kind === "line" && names.length) {
    const legend = document.createElement("div");
    legend.className = "plot-legend";
    names.forEach((name, k) => {
      const item = document.createElement("span");
      const key = document.createElement("i");
      key.className = `key line ${k < 3 ? `key-${k + 1}` : "ink"}`;
      item.append(key, ` ${name}`);
      legend.append(item);
    });
    wrap.append(legend);
  }
  const canvas = document.createElement("canvas");
  canvas.className = "chart";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", spec.title ? String(spec.title) : `${kind} plot from the script`);
  wrap.append(canvas);
  const labels = Array.isArray(spec.labels) ? spec.labels.map(String) : null;
  const chart = new Chart(canvas, {
    xLabel: spec.xLabel ? String(spec.xLabel) : "",
    yLabel: spec.yLabel ? String(spec.yLabel) : "",
    draw(ctx, c) {
      const theme = c.theme;
      const colours = [theme.series1, theme.series2, theme.series3];
      if (kind === "scatter") {
        ys[0].forEach((y, i) => {
          if (!Number.isFinite(x[i]) || !Number.isFinite(y)) return;
          marker(ctx, "circle", c.sx(x[i]), c.sy(y), 4, theme.series1, theme.surface);
          if (labels && labels.length <= 80 && labels[i]) {
            ctx.font = `11px ${theme.font}`;
            ctx.fillStyle = theme.ink2;
            ctx.textBaseline = "middle";
            ctx.fillText(labels[i], c.sx(x[i]) + 6, c.sy(y));
          }
        });
        return;
      }
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "round";
      ys.forEach((y, k) => {
        ctx.strokeStyle = k < 3 ? colours[k] : theme.ink2;
        ctx.beginPath();
        let open = false;
        y.forEach((value, i) => {
          if (!Number.isFinite(value) || !Number.isFinite(x[i])) {
            open = false;
            return;
          }
          if (open) ctx.lineTo(c.sx(x[i]), c.sy(value));
          else ctx.moveTo(c.sx(x[i]), c.sy(value));
          open = true;
        });
        ctx.stroke();
      });
    },
  });
  chart.setDomain(padded(...extentOf([x]), kind === "line" ? 0 : 0.05), padded(...extentOf(ys), 0.06));
  chart.theme = readTheme(canvas);
  charts.push(chart);
  queueMicrotask(() => chart.render());
  return wrap;
}

/**
 * Wire up the cell. options: textarea, run, stop, status, output (elements),
 * worker (URL of script-worker.js), onChange(text), onSelect(id) -> error
 * text or null, beforeRun().
 */
export function attachScriptCell({ textarea, run, stop, status, output, worker: workerUrl, onChange, onSelect, beforeRun, files = () => ({}) }) {
  let worker = null;
  let workerReady = false;
  let started = 0;
  let entries = 0;
  let charts = [];

  const setStatus = (text, kind = "") => {
    status.textContent = text;
    status.className = `code-status ${kind}`.trim();
  };

  const append = (node) => {
    if (entries === MAX_ENTRIES) {
      const pre = document.createElement("pre");
      pre.className = "warn";
      pre.textContent = `Only the first ${MAX_ENTRIES} outputs are shown.`;
      output.append(pre);
    }
    entries++;
    if (entries <= MAX_ENTRIES) output.append(node);
  };

  const print = (text, level = "log") => {
    const pre = document.createElement("pre");
    if (level !== "log") pre.className = level;
    pre.textContent = text;
    append(pre);
  };

  const finish = (text, kind) => {
    worker?.terminate();
    worker = null;
    run.disabled = false;
    stop.disabled = true;
    setStatus(text, kind);
  };

  const onMessage = ({ data }) => {
    try {
      handle(data);
    } catch (error) {
      print(`Could not show this output: ${error.message}`, "error");
    }
  };

  const handle = (data) => {
    switch (data?.type) {
      case "ready":
        workerReady = true;
        break;
      case "print":
        print(String(data.text), data.level);
        break;
      case "table":
        append(renderTable(Array.isArray(data.rows) ? data.rows : [], Array.isArray(data.columns) ? data.columns : null, data.more));
        break;
      case "plot":
        append(renderPlot(data.kind === "line" ? "line" : "scatter", data.spec ?? {}, charts));
        break;
      case "select": {
        const problem = onSelect?.(data.id);
        if (problem) print(`select: ${problem}`, "warn");
        break;
      }
      case "done":
        if (data.value !== null && data.value !== undefined) print(data.value);
        finish(`Done in ${data.ms.toFixed(1)} ms.`, "ok");
        break;
      case "failed":
        print(`${data.message}${data.line ? ` (line ${data.line})` : ""}`, "error");
        finish(`Stopped with an error after ${data.ms.toFixed(1)} ms${data.line ? `, at line ${data.line}` : ""}.`, "fail");
        break;
      default:
        break;
    }
  };

  const start = () => {
    if (worker) return;
    output.replaceChildren();
    entries = 0;
    charts = [];
    workerReady = false;
    // beforeRun may refuse the run by returning a reason.
    const refused = beforeRun?.();
    if (typeof refused === "string") {
      setStatus(refused, "fail");
      return;
    }
    try {
      worker = new Worker(workerUrl, { type: "module" });
    } catch (error) {
      finish(`Scripts cannot run here: ${error.message}. Open the page from its own address.`, "fail");
      return;
    }
    // What a worker sent waits for the end of a press; nothing of it is shown once the run was stopped or its output cleared (blind mode).
    const mine = worker;
    worker.onmessage = afterPress((event) => worker === mine && onMessage(event));
    const failed = (event) => {
      if (worker !== mine) return;
      if (!workerReady) {
        finish(`The script worker failed to start${event.message ? `: ${event.message}` : ""}. Scripts need module workers (Safari 15 or later).`, "fail");
        return;
      }
      // An error thrown in a timer or event callback, outside the script's own await chain.
      print(`${event.message || "Uncaught error"} (in a callback; the line is not known)`, "error");
      finish("Stopped with an error in a callback.", "fail");
    };
    worker.onerror = afterPress(failed, (event) => event.preventDefault?.());
    started = performance.now();
    run.disabled = true;
    stop.disabled = false;
    setStatus("Running…");
    worker.postMessage({ type: "run", code: textarea.value, files: files() });
  };

  run.addEventListener("click", start);
  stop.addEventListener("click", () => {
    if (worker) finish(`Stopped after ${((performance.now() - started) / 1000).toFixed(1)} s; the script's worker was ended.`, "fail");
  });
  textarea.addEventListener("input", () => onChange?.(textarea.value));
  textarea.addEventListener("keydown", (event) => {
    // Tab indents (a hardware keyboard); Esc then Tab leaves the editor.
    const selection = textarea.selectionStart !== textarea.selectionEnd;
    if (event.key === "Tab" && !selection && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !textarea.dataset.escaped) {
      event.preventDefault();
      insertText(textarea, "  ");
    } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      start();
    }
    textarea.dataset.escaped = event.key === "Escape" ? "1" : "";
  });

  return {
    /** Stop any run and empty the output, with a note in the status. */
    clear(note = "") {
      if (worker) {
        worker.terminate();
        worker = null;
        run.disabled = false;
        stop.disabled = true;
      }
      output.replaceChildren();
      entries = 0;
      charts = [];
      setStatus(note);
    },
    /** Redraw the script's plots, e.g. after a change of colour scheme. */
    redraw() {
      for (const chart of charts) chart.render();
    },
    setText(text) {
      if (textarea.value !== text) textarea.value = text;
    },
    /** Replace the whole script, keeping undo where the browser allows. */
    replace(text) {
      textarea.focus();
      textarea.select();
      insertText(textarea, text);
      onChange?.(textarea.value);
    },
    get running() {
      return Boolean(worker);
    },
  };
}

// ---------------------------------------------------------------- Run it here

/**
 * "Run it here" of the code panel: run `source`, the code shown, as it is
 * shown, in a fresh worker of its own (script-worker.js, the script cell's):
 * never on the page, so nothing in it can reach the page, its storage or its
 * logs. Only its last line, `({ a, b });`, changes: instead of showing its
 * results it prints them, as JSON after a marker made for this run, and this
 * resolves to that object for the page to compare. Typed arrays arrive as
 * arrays; non-finite numbers as tagged objects ({ "$num": "NaN" }) turned
 * back into numbers, so that a class label written "NaN" or "Infinity" stays
 * text. `files` go with it, as in the script cell. Rejects with the error the
 * code threw (its message as the worker gives it), or when it took more
 * than `timeoutMs`.
 */
export function runShownCode(source, files = {}, { timeoutMs = 120000 } = {}) {
  const lastLine = /\n\(\{ ([^}]*) \}\);$/;
  if (typeof source !== "string" || !lastLine.test(source)) return Promise.reject(new Error("The code shown does not end with its results."));
  const marker = `patworks-run-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}:`;
  const encode = `(key, value) => (ArrayBuffer.isView(value) ? Array.from(value) : typeof value === "number" && !Number.isFinite(value) ? { $num: String(value) } : value)`;
  const body = source.replace(lastLine, `\nprint(${JSON.stringify(marker)} + JSON.stringify({ $1 }, ${encode}));`);
  const decode = (key, value) => (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$num === "string" ? Number(value.$num) : value);
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL("script-worker.js", import.meta.url), { type: "module" });
    } catch (error) {
      reject(new Error(`code cannot run here: ${error.message}`));
      return;
    }
    let found = null;
    const end = (fn, value) => {
      clearTimeout(timer);
      worker.terminate();
      whenReleased(() => fn(value)); // (the page shows it at once: not during a press)
    };
    const timer = setTimeout(() => end(reject, new Error(`it took more than ${Math.round(timeoutMs / 60000)} minutes`)), timeoutMs);
    worker.onerror = (event) => {
      event.preventDefault?.();
      end(reject, new Error(event.message || "the worker failed"));
    };
    worker.onmessage = ({ data }) => {
      if (data?.type === "ready") worker.postMessage({ type: "run", code: body, files });
      else if (data?.type === "print" && typeof data.text === "string" && data.text.startsWith(marker)) found = data.text.slice(marker.length);
      else if (data?.type === "failed") end(reject, new Error(data.message));
      else if (data?.type === "done") {
        if (found === null) return end(reject, new Error("the code shown printed no results"));
        try {
          end(resolve, JSON.parse(found, decode));
        } catch (error) {
          end(reject, error);
        }
      }
    };
  });
}

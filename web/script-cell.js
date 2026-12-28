// The page side of the script cell: a plain textarea that behaves well on an
// iPad (no autocorrect, 16 px so Safari does not zoom, Tab indents), a fresh
// module Web Worker per run (script-worker.js) so Stop can always end it, and
// rendering of what the script prints, tabulates and plots.

import { Chart, marker, padded, readTheme } from "./plot.js";
import { afterPress, whenReleased } from "./press.js";

const MAX_ENTRIES = 200;

/** Insert text at the cursor and keep the browser's undo history if it can: only where it has the keyboard, or another field would get the text. */
function insertText(textarea, text) {
  textarea.focus();
  if (document.activeElement !== textarea || !document.execCommand?.("insertText", false, text)) textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, "end");
}

const TYPES = { csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json", html: "text/html", svg: "image/svg+xml", md: "text/markdown" };
/** A name that a device takes for a file, and that shows as it is (no folder, no control character or change of direction). */
const fileName = (name) => {
  const plain = name.replace(/[\p{C}\u2028\u2029]/gu, "").replace(/[\\/:*?"<>|]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "");
  const [, stem, ending = ""] = /^(.*?)(\.\w{1,8})?$/u.exec(plain);
  return stem ? [...stem].slice(0, 80).join("") + ending : "script.txt";
};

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
 * A figure of pw.plots in `box`, its place in the output: empty until figure.js
 * is here, which comes with the first one. It is drawn after Stop too, as all
 * that a run gave stays, but not once the output was cleared. Where the file
 * does not come, the box says so and has the numbers.
 */
async function renderFigure(box, figure, charts, save) {
  let draw;
  try {
    const { drawFigure } = await import("./figure.js");
    draw = () => [drawFigure(figure, { charts, save, width: box.clientWidth })];
  } catch (error) {
    draw = () => {
      const pre = document.createElement("pre");
      pre.className = "error";
      pre.textContent = `This figure cannot be drawn: figure.js did not load; is the device offline? (${error.message}) Its first numbers:`;
      const [{ columns, matrix }] = figure.tables;
      const wide = matrix?.columns.length ?? 0;
      const names = [...columns.map(({ name }) => name), ...Array.from(matrix?.columns.slice(0, 20) ?? [])];
      const count = columns[0].values.length;
      const rows = Array.from({ length: Math.min(count, 50) }, (_, i) => Object.fromEntries(names.map((name, j) => [name, j < columns.length ? columns[j].values[i] : matrix.values[i * wide + j - columns.length]])));
      return [pre, renderTable(rows, names, count - rows.length)];
    };
  }
  whenReleased(() => {
    if (!box.isConnected) return;
    box.replaceChildren(...draw());
    box.style.minHeight = "";
  });
}

/**
 * Wire up the cell. options: textarea, run, stop, status, output, kept
 * (elements; kept has a span and the button "Put my script back"), worker (URL
 * of script-worker.js), onChange(text), onSelect(id) -> error text or null,
 * beforeRun(), confirmation() -> what a script gets under that name (after
 * beforeRun, so that the run is in the log), keepAs() -> the name under which the kept scripts of the study
 * on screen are stored in this tab, download(name, text, type).
 */
export function attachScriptCell({ textarea, run, stop, status, output, kept, worker: workerUrl, onChange, onSelect, beforeRun, keepAs, download, files = () => ({}), confirmation }) {
  let worker = null;
  let workerReady = false;
  let started = 0;
  let entries = 0;
  let charts = [];
  let offered = new Map(); // the files of the last run, by the name the script gave
  let ran = null; // the script that gave the output, or gives it now
  let typedOn = null; // the same with what was typed in it since
  let other = false; // another one stands in the cell since: put there, not typed
  let word = ""; // what was said of it
  let pressed = false; // it was started with the button
  let atText = false; // and since then one has gone to the text

  /** Is the output of this text, or was it before one typed on in it? */
  const itsOutput = (text) => text === ran || text === typedOn;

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

  /** A file that the script gives: a button that saves it. (Beside the count of outputs; the worker limits these.) That of a report with `figures` waits for their pictures. */
  const offer = ({ name, text, bytes, figures }) => {
    let button = offered.get(name)?.button;
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.addEventListener("click", () => {
        const file = fileName(name);
        giveFile(file, offered.get(name).text, TYPES[/\.(\w+)$/.exec(file)?.[1].toLowerCase()] ?? "text/plain");
      });
      output.append(button);
    }
    const ready = (said = "") => {
      button.textContent = `Save ${fileName(name)} (${bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`}${said})`;
      button.disabled = false;
    };
    const own = { button, text };
    offered.set(name, own);
    if (!figures) return ready();
    button.disabled = true;
    button.textContent = `Drawing the pictures of ${fileName(name)}…`;
    // (Not once the output was cleared or the script gave another file of this name.)
    const wanted = () => offered.get(name) === own;
    import("./report-pictures.js").then(({ withPictures }) => withPictures(text, figures, wanted)).then(
      (made) => made && whenReleased(() => {
        if (!wanted()) return;
        own.text = made.html;
        bytes = new Blob([own.text]).size;
        ready(made.missing ? `, ${made.missing} of ${figures.length} pictures missing` : "");
      }),
      (error) => whenReleased(() => {
        if (!wanted()) return;
        ready(", without its pictures");
        print(`The pictures of ${fileName(name)} are not in it: what draws them did not load; is the device offline? (${error.message})`, "warn");
      }),
    );
  };

  const giveFile = (file, data, type) => {
    download(file, data, type);
    if (!worker) setStatus(`${file} offered. On an iPad, Safari asks before saving it (by default to Downloads in Files).`);
  };

  const print = (text, level = "log") => {
    const pre = document.createElement("pre");
    if (level !== "log") pre.className = level;
    pre.textContent = text;
    append(pre);
  };

  /** What a run said and the first of what it gave come up from behind the edge of the window, the bar of the stages or a tablet's keyboard; not when one has scrolled away from Run. */
  const bringIntoSight = () => {
    const { offsetTop = 0, height = innerHeight } = globalThis.visualViewport ?? {};
    const lower = Math.min(document.getElementById("model-bar")?.getBoundingClientRect().top || Infinity, offsetTop + height);
    const line = status.getBoundingClientRect();
    const first = output.firstElementChild?.getBoundingClientRect();
    const end = first ? Math.min(first.bottom, first.top + 72) : line.bottom;
    const { top } = run.getBoundingClientRect();
    if (end > lower && top >= 0 && top < lower) scrollBy(0, Math.min(end - lower + 8, line.top - 120));
  };

  const finish = (text, kind) => {
    worker?.terminate();
    worker = null;
    run.disabled = false;
    stop.disabled = true;
    if (other) return setStatus(`${word} The other script: ${text}`.trim());
    setStatus(text, kind);
    if (pressed && !(atText && document.activeElement === textarea)) bringIntoSight(); // (one who is writing keeps the text where it is)
  };

  /** Another text was put in the cell. What the script before gave stays, for it can have taken minutes, but greyed and with a word, until the next run. */
  const place = (text, said) => {
    const was = other || word;
    other = (Boolean(worker) || output.childElementCount > 0) && !itsOutput(text);
    word = said;
    output.classList.toggle("before", other);
    if (worker) setStatus(other ? `${said} Another script still runs: wait for it, or press Stop.`.trim() : "Running…");
    else if (other || was || said) setStatus(`${said}${other ? " What stands below is from another script." : ""}`.trim());
  };
  const emptied = () => {
    output.replaceChildren();
    output.classList.remove("before");
    entries = 0;
    charts = [];
    offered = new Map();
    other = false;
    word = "";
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
      case "figure": {
        const box = document.createElement("div");
        box.style.minHeight = "290px";
        append(box);
        if (box.isConnected) renderFigure(box, data.figure, charts, giveFile).catch((error) => print(`Could not show this figure: ${error.message}`, "error"));
        break;
      }
      case "save":
        offer(data);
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

  const start = (byButton) => {
    if (worker) return;
    emptied();
    ran = typedOn = textarea.value;
    pressed = byButton;
    atText = false;
    workerReady = false;
    // beforeRun may refuse the run by returning a reason.
    const refused = beforeRun?.();
    if (typeof refused === "string") {
      setStatus(refused, "fail");
      return;
    }
    const confirmed = confirmation(); // (before there is a worker: without it nothing runs)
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
    worker.postMessage({ type: "run", code: ran, files: files(), confirmation: confirmed });
  };

  // Scripts of the person's own that the page took out of the cell for a text it writes itself (its settings as code, an
  // example): "Put my script back" gives them back, the last one first. None is ever dropped: the browser's undo and redo
  // too bring texts into the cell and take them out.
  const [keptText, back] = kept.children;
  const pages = new Set(); // what the page wrote
  const ofPage = (text) => !text.trim() || pages.has(text);
  const ownOf = new Map(); // by study
  let own = [];
  let before = ""; // the text in the cell until now
  let given = null; // the one that came back last
  let writing = false;
  const exchanges = []; // [the text before, the text after, what was said of it]: undo and redo do them again
  /** Kept across a reload of this tab, but not in the browser's lasting storage, which the logs need. */
  const keep = () => {
    ownOf.set(keepAs(), own);
    try {
      sessionStorage.setItem(keepAs(), JSON.stringify(own));
    } catch {
      // No room, or no storage: kept until a reload.
    }
  };
  const stored = () => {
    try {
      const list = JSON.parse(sessionStorage.getItem(keepAs()));
      return Array.isArray(list) ? list.filter((script) => typeof script === "string") : [];
    } catch {
      return [];
    }
  };
  /** What `own` holds, once `text` is in the cell. */
  const follow = (text) => {
    if (own.includes(text)) own = own.filter((script) => script !== (given = text));
    else if (before === given && before !== text && ofPage(text) && !own.includes(before)) own = [...own, before]; // (its return was undone)
    before = text;
  };
  const showKept = () => {
    const count = own.length;
    if (!count && kept.hidden) return;
    if (!count) kept.style.minHeight = `${kept.offsetHeight}px`; // (what is below stays where it is under a second tap)
    kept.hidden = false;
    keptText.textContent = !count
      ? "Your script is back in the cell."
      : `${ofPage(textarea.value) ? "Your own script is not in the cell: put it back before you save the analysis if it belongs in it." : "Another script of your own is kept."}${count > 1 ? ` (${count} are kept.)` : ""}`;
    back.style.visibility = count ? "" : "hidden";
  };
  /** Take the text of the cell out for another, which `write` puts there: a script of the person's own is kept first. `first`: the others come back before it. `said`: of the new one. */
  const exchange = (text, write, { first = false, said = "" } = {}) => {
    const now = textarea.value;
    if (now !== text && !ofPage(now)) {
      own = own.filter((script) => script !== now);
      own = first ? [now, ...own] : [...own, now];
    }
    writing = true;
    write(text);
    writing = false;
    follow(text);
    keep();
    showKept();
    if (now !== text) exchanges.push([now, text, said]);
    place(text, said);
  };
  back.addEventListener("click", () => {
    if (own.length) exchange(own.at(-1), cell.replace, { first: true });
    if (!own.length) run.focus({ preventScroll: true });
  });

  run.addEventListener("click", () => start(true));
  stop.addEventListener("click", () => {
    if (worker) finish(`Stopped after ${((performance.now() - started) / 1000).toFixed(1)} s; the script's worker was ended.`, "fail");
  });
  textarea.addEventListener("input", () => {
    if (writing) return;
    const [count, from, text] = [own.length, before, textarea.value];
    follow(text);
    if (own.length !== count) keep();
    if (count || own.length) showKept();
    // (Undone or redone, an exchange is one again: what stands below is of the script in the cell, or no longer.)
    const redone = exchanges.findLast(([a, b]) => a === from && b === text);
    if (redone || exchanges.some(([a, b]) => a === text && b === from)) place(text, itsOutput(text) ? "" : (redone?.[2] ?? ""));
    else if (!other) typedOn = text;
    onChange?.(text);
  });
  for (const type of ["pointerdown", "keydown", "input"]) textarea.addEventListener(type, () => (atText = true));
  textarea.addEventListener("keydown", (event) => {
    // Tab indents (a hardware keyboard); Esc then Tab leaves the editor.
    const selection = textarea.selectionStart !== textarea.selectionEnd;
    if (event.key === "Tab" && !selection && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !textarea.dataset.escaped) {
      event.preventDefault();
      insertText(textarea, "  ");
    } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      start(false); // (one is writing: the text stays where it is)
    }
    textarea.dataset.escaped = event.key === "Escape" ? "1" : "";
  });

  const cell = {
    /** Stop any run and empty the output, with a note in the status. */
    clear(note = "") {
      if (worker) {
        worker.terminate();
        worker = null;
        run.disabled = false;
        stop.disabled = true;
      }
      emptied();
      setStatus(note);
    },
    /** Redraw the script's plots, e.g. after a change of colour scheme. */
    redraw() {
      for (const chart of charts) chart.render();
    },
    /** The script of a file, say. (A text field has line feeds only.) */
    setText(text) {
      const lines = text.replace(/\r\n?/g, "\n");
      if (textarea.value !== lines) exchange(lines, () => (textarea.value = lines));
    },
    ofPage,
    /** The script of a study that comes on screen, with those kept for it. `byPage`: the page wrote it. */
    open(text, byPage) {
      if (byPage) pages.add(text);
      textarea.value = text;
      own = ownOf.get(keepAs()) ?? stored();
      given = null;
      before = textarea.value;
      kept.hidden = true;
      kept.style.minHeight = "";
      if (own.length) showKept();
    },
    /** Put a text of the page's own in the cell, and say so (`said`). */
    put(text, said) {
      pages.add(text);
      exchange(text, cell.replace, { said });
    },
    /** Replace the whole script, keeping undo where the browser allows. The keyboard goes back to where it was, and that of a tablet stays away. */
    replace(text) {
      const had = document.activeElement;
      const [x, y] = [scrollX, scrollY];
      textarea.inputMode = "none";
      textarea.focus({ preventScroll: true });
      textarea.select();
      insertText(textarea, text);
      if (textarea.value !== text) textarea.value = text;
      textarea.setSelectionRange(0, 0);
      textarea.scrollTop = 0;
      textarea.blur();
      textarea.inputMode = "";
      had?.focus({ preventScroll: true });
      scrollTo(x, y);
      onChange?.(text);
    },
    get running() {
      return Boolean(worker);
    },
  };
  return cell;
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

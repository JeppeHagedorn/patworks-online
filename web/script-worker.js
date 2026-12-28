// Runs a script from the page's script cell in a module Web Worker, away from
// the page: a long or endless script cannot freeze the page, and Stop ends it
// by terminating this worker. This is not a security sandbox: the worker has
// the page's origin and network access. Run only scripts you trust.
//
// The script is the body of an async function. It can `await import(...)` the
// public API (patworks.js) and gets these names:
//   console.log / info / warn / error / table   write into the cell's output
//   print(...values)                            the same as console.log
//   table(rows, columns?)                       an array of objects as a table
//   plot(figure, ...)                           figures of pw.plots, one or more, or a list:
//                                               plot(await pw.plots.spectra(cal))
//   plot.scatter({ x, y, labels?, xLabel?, yLabel?, title? })
//   plot.line({ x, ys: [[...], ...], names?, xLabel?, yLabel?, title? })
//   save(name, text)                            a button in the output that saves the
//                                               text as a file (nothing is saved
//                                               without a press); in place of the
//                                               text a report of pw.report, which the
//                                               page saves with its pictures
//   select(id)                                  select a beer on the page, e.g. "T2"
//   files                                       attached files, name -> text,
//                                               or bytes (Uint8Array) for SPC,
//                                               OPUS, MRSpectra and other
//                                               binary files
//   confirmation                                the page's log of the test results, and which are
//                                               hidden, as they were when the script
//                                               started: pw.report reads it by itself

// At most this many outputs per run: an endless print loop must not flood
// the page, or Stop could not be pressed.
const MAX_OUTPUTS = 200;
let outputs = 0;
const post = (message) => self.postMessage(message);
const send = (message) => {
  outputs++;
  if (outputs <= MAX_OUTPUTS) post(message);
  else if (outputs === MAX_OUTPUTS + 1) post({ type: "print", level: "warn", text: `Only the first ${MAX_OUTPUTS} outputs are shown; later ones are dropped.` });
};

/** Plain, cloneable data: typed arrays to arrays, class instances to objects. */
function plain(value, depth = 0) {
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value); // NaN, Infinity survive JSON
  if (typeof value === "bigint" || typeof value === "symbol") return String(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return "…";
  if (ArrayBuffer.isView(value)) return Array.from(value, (item) => plain(item, depth + 1));
  if (Array.isArray(value)) return value.map((item) => plain(item, depth + 1));
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : "Invalid Date";
  if (value instanceof Map) return Array.from(value, ([key, item]) => [plain(key, depth + 1), plain(item, depth + 1)]);
  if (value instanceof Set) return Array.from(value, (item) => plain(item, depth + 1));
  if (value instanceof Error) return { error: value.name, code: value.code, message: value.message };
  const out = {};
  for (const [key, item] of Object.entries(value)) if (typeof item !== "function") out[key] = plain(item, depth + 1);
  return out;
}

/** Text for any thrown or printed value, without ever throwing. */
function safeString(value) {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** One value as text: numbers at full precision, long arrays shortened. */
function text(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (value instanceof Error) return `${value.name}${value.code ? ` ${value.code}` : ""}: ${value.message}`;
  if (ArrayBuffer.isView(value)) {
    const items = Array.from(value.slice(0, 8), String).join(", ");
    return `${value.constructor.name}(${value.length}) [${items}${value.length > 8 ? ", …" : ""}]`;
  }
  try {
    const json = JSON.stringify(plain(value), (key, item) => (Array.isArray(item) && item.length > 12 ? [...item.slice(0, 12), `… ${item.length - 12} more`] : item), 2);
    return json === undefined ? String(value) : json.length > 4000 ? `${json.slice(0, 4000)} …` : json;
  } catch {
    return safeString(value);
  }
}

const say = (level) => (...values) => send({ type: "print", level, text: values.map(text).join(" ") });
const table = (rows, columns) => {
  const list = plain(Array.isArray(rows) || ArrayBuffer.isView(rows) ? Array.from(rows) : Object.values(rows ?? {}));
  const names = Array.isArray(columns) ? columns.map(safeString) : null;
  send({ type: "table", rows: list.slice(0, 500), more: Math.max(0, list.length - 500), columns: names });
};
/**
 * Figures, by structured clone: plain() would write their gaps as text and cut
 * them short. A figure may hold millions of numbers, in two threads, and
 * Safari closes a page that takes too much: so all of a run hold at most
 * MAX_FIGURES bytes of them together.
 */
const MAX_FIGURES = 120e6;
let figures = 0;
const pictured = new Map(); // bytes of the figures of a saved report, by its name
/** What the page has of a run already: from plot() and with its reports. */
const held = () => [...pictured.values()].reduce((sum, size) => sum + size, figures);
/** How many bytes of numbers a figure holds; refused where it holds what cannot go to the page. */
function bytesOf(figure) {
  const buffers = new Set();
  // A figure goes to the page as a copy, and what computes cannot be copied: said with its place, not as "could not be cloned".
  const places = ["figure"];
  const walk = (value) => {
    const promise = typeof value?.then === "function";
    if (promise || typeof value === "function" || typeof value === "symbol") throw new TypeError(`A figure holds numbers, text and lists, and ${places.join(".")} is ${promise ? "still being made: write await in front of it" : `a ${typeof value}`}.`);
    if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
    else if (value && typeof value === "object") for (const key of Object.keys(value)) places.push(key), walk(value[key]), places.pop();
  };
  walk(figure);
  return [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0);
}
const plot = (...given) => {
  const list = given.length ? given.flat() : [undefined];
  const early = list.filter((figure) => typeof figure?.then === "function");
  for (const promise of early) promise.then(undefined, () => {}); // (or its own refusal comes later, as a second error without a line)
  if (early.length) throw new TypeError("plot() was given a figure that is still being made: write plot(await pw.plots.spectra(...)), with await.");
  for (const figure of list) {
    if (!figure?.figure) throw new TypeError("plot(figure) takes a figure that pw.plots makes, as in plot(await pw.plots.spectra(cal)). For numbers of your own there are plot.line({ x, ys }) and plot.scatter({ x, y }).");
    const bytes = bytesOf(figure);
    if (held() + bytes > MAX_FIGURES) say("warn")(`The figure ${safeString(figure.title ?? figure.kind)} is not shown: the figures of a run hold at most ${MAX_FIGURES / 1e6} MB of numbers together. Draw fewer spectra or variables, or run the script in parts.`);
    else {
      figures += bytes;
      send({ type: "figure", figure });
    }
  }
};
plot.scatter = (spec) => send({ type: "plot", kind: "scatter", spec: plain(spec) });
plot.line = (spec) => send({ type: "plot", kind: "line", spec: plain(spec) });
const cell = {
  console: { log: say("log"), info: say("log"), warn: say("warn"), error: say("error"), table },
  print: say("log"),
  table,
  plot,
  select: (id) => send({ type: "select", id: String(id) }),
  files: Object.freeze({}),
};
const NAMES = Object.keys(cell);

/**
 * A file for the person to save: the page shows a button. The same name again
 * takes the place of the first. (A name of the worker, not of `cell`: a
 * script that declares a `save` of its own, as older ones may, still runs.)
 */
const MAX_SAVED = 50e6; // bytes, all files of a run together
const saved = new Map(); // bytes by name
let saves = 0;
self.save = (name, content) => {
  if (typeof content?.then === "function") throw new TypeError("save() was given what is still being made: write await in front of it.");
  // (A report has its page and its figures; the page makes the pictures of these.)
  const isReport = typeof content?.html === "string" && Array.isArray(content.figures);
  const text = isReport ? content.html : content;
  if (typeof text !== "string") throw new TypeError("save(name, text) takes text, such as pw.datasets.toCSV(dataset) or JSON.stringify(value) gives, or a report that pw.report makes.");
  const file = safeString(name);
  const bytes = new Blob([text]).size;
  let others = 0;
  for (const [other, size] of saved) if (other !== file) others += size;
  const refused = ++saves > MAX_OUTPUTS ? `only the first ${MAX_OUTPUTS} files of a run are.` : others + bytes > MAX_SAVED ? `scripts can give at most ${MAX_SAVED / 1e6} MB of files.` : "";
  if (refused) return say("warn")(`${file} is not kept: ${refused}${saved.has(file) ? " The one saved before under this name stays." : ""}`);
  saved.set(file, bytes);
  pictured.delete(file);
  if (!isReport || !content.figures.length) return post({ type: "save", name: file, text, bytes });
  // (Its numbers are in the text and the files already: what is drawn alone goes to the page.)
  const before = held();
  let own = 0;
  const drawn = content.figures.map(({ id, caption, width, dataFiles, figure }) => {
    const bare = { ...figure, tables: (figure.tables ?? []).map(({ name, columns }) => ({ name, columns: columns.slice(0, 1) })) };
    const size = bytesOf(bare);
    if (before + own + size > MAX_FIGURES) return { id, dataFiles, why: `the figures of a run hold at most ${MAX_FIGURES / 1e6} MB of numbers together` };
    own += size;
    return { id, caption, width, dataFiles, figure: bare };
  });
  pictured.set(file, own);
  post({ type: "save", name: file, text, bytes, figures: drawn });
};
const AsyncFunction = (async () => {}).constructor;

// Line numbers in a stack trace include the lines the Function constructor
// adds before the body; measure how many on this engine.
let lineOffset = null;
try {
  new AsyncFunction(...NAMES, "throw new Error('probe');\n//# sourceURL=script.js")().catch((probe) => {
    const match = /script\.js:(\d+):\d+|<anonymous>:(\d+):\d+/.exec(probe.stack ?? "");
    lineOffset = match ? Number(match[1] ?? match[2]) - 1 : null;
  });
} catch {
  lineOffset = null;
}

function lineOf(error) {
  let stack = "";
  try {
    stack = typeof error?.stack === "string" ? error.stack : "";
  } catch {
    stack = "";
  }
  const match = /script\.js:(\d+):\d+|<anonymous>:(\d+):\d+/.exec(stack);
  if (match && lineOffset !== null) return Number(match[1] ?? match[2]) - lineOffset;
  return null;
}

/** A value of the page with everything in it frozen. (Lists and records alone: a typed array cannot be frozen.) */
const frozen = (value) => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) Object.values(Object.freeze(value)).forEach(frozen);
  return value;
};
// (A name of the worker as `save` is. No script can change it, what is in it or what stands under the name: a report made while results are hidden would show them.)
let confirmed = null;
Object.defineProperty(self, "confirmation", { get: () => confirmed, configurable: false });

self.onmessage = async ({ data }) => {
  if (data?.type !== "run") return;
  outputs = 0;
  confirmed = frozen(data.confirmation ?? null);
  // Attached files by name; asking for a name that is not attached is an
  // error that lists the names that are.
  const attached = Object.freeze(Object.assign(Object.create(null), data.files ?? {}));
  cell.files = new Proxy(attached, {
    get(target, name) {
      if (typeof name !== "string" || name in target || name === "then" || name === "toJSON") return target[name];
      const names = Object.keys(target);
      throw new Error(`No attached file is called "${name}". ${names.length ? `Attached: ${names.map((n) => `"${n}"`).join(", ")}.` : "No files are attached: use Attach files…"}`);
    },
  });
  const started = performance.now();
  let run;
  try {
    run = new AsyncFunction(...NAMES, `${data.code}\n//# sourceURL=script.js`);
  } catch (error) {
    // A syntax error: the Function constructor gives no line number.
    post({ type: "failed", message: `${error.name}: ${error.message}`, line: null, ms: performance.now() - started });
    return;
  }
  try {
    const value = await run(...NAMES.map((name) => cell[name]));
    post({ type: "done", ms: performance.now() - started, value: value === undefined ? null : text(value) });
  } catch (error) {
    let message;
    try {
      message = error instanceof Error ? (error.code ? `${error.code}: ${error.message}` : `${error.name}: ${error.message}`) : `Thrown: ${text(error)}`;
    } catch {
      message = `Thrown: ${safeString(error)}`;
    }
    post({ type: "failed", message, line: lineOf(error), ms: performance.now() - started });
  }
};

post({ type: "ready" });

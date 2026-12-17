// Reading MRSpectra Raman exports: a float32 binary (.mrspectra) and a JSON
// sidecar of the same name describing its dimensions. No DOM, no engine:
// used by patworks.js in a page, in the script cell's worker and under Node.
// Follows the PATworks MATLAB reader (+patworks/+io/readMRSpectra.m) in what
// it accepts, what it refuses and in which order it checks.
//
// The sidecar is one JSON object with spectraDimensions (or peakDimensions,
// or Dimensions: the shape alone). Its Shape lists the dimensions; the
// binary holds exactly prod(Shape) little-endian float32 values in C order,
// the last dimension being the spectrum. Leading dimensions (channel,
// repetition, ...) are flattened in C order, one row per spectrum, and each
// row keeps its coordinate along each of them: AxesCoords[k] when given,
// else 1..size (0..size-1 for a dimension whose label starts with
// "channel"). AxesCoords of the last dimension is the axis; without it the
// axis is the variable index 1..p ("Variable index", unit "index"). Labels
// and Units name each dimension.
//
// JSON is read as MATLAB's jsondecode reads it where that matters here: a
// list of numbers is a numeric vector (null in it is a missing value, NaN),
// a single number a vector of one, and AxesCoords may be a list of lists or
// of numbers (each number then one dimension's single coordinate).

export class MrSpectraError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PatworksError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const LIMITS = Object.freeze({ bytes: 64e6, metadata: 16777216, rows: 200000, cells: 50e6 });

const fail = (code, message, details) => {
  throw new MrSpectraError(code, message, details);
};

/** A JSON value as a numeric vector, as jsondecode gives it (null is NaN), or null when it is not one. */
function numbers(value) {
  if (typeof value === "number") return [value];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "number" || v === null)) return null;
  return value.map((v) => (v === null ? NaN : v));
}

/** jsondecode's emptiness: [], "" and null are empty (an object, even {}, is not). */
const isEmpty = (value) =>
  value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** The number of elements MATLAB sees in a decoded JSON value. */
const count = (value) => (typeof value === "string" ? value.length : Array.isArray(value) ? value.length : value === null ? 0 : 1);

/** Labels or Units: one text per dimension, else null (the defaults; PATworks uses them unless numel matches). */
function texts(value, n, what, prefix) {
  if (typeof value === "string" && value.length === n) {
    // jsondecode gives a char vector, of value.length elements; MATLAB then
    // takes it as one text, which is enough for one dimension only.
    if (n === 1) return [value];
    fail("INVALID_METADATA", `${prefix}${what} is one text of ${n} characters for ${n} dimensions; give one text per dimension.`);
  }
  if (Array.isArray(value) && value.length === n && value.every((v) => typeof v === "string")) return value;
  return null;
}

/**
 * The spectra of one MRSpectra binary and its sidecar.
 * view: the binary, as a DataView (patworks.js makes it); json: the
 * sidecar's text. options: { file (name, for messages), metadataBytes (the
 * sidecar's size in bytes), cells, rows }.
 * Returns { axis, axisLabel, axisUnit, axisProvided, rows: [Float64Array],
 * shape, dimensions: [{ label, unit, size }] (the leading ones), coordinates
 * (per row, one value per leading dimension), metadata (the parsed JSON) }.
 */
export function readMrSpectra(view, json, options = {}) {
  const file = options.file ?? null;
  const prefix = file ? `${file}: ` : "";
  const cellBudget = options.cells ?? LIMITS.cells;
  const rowBudget = options.rows ?? LIMITS.rows;
  if (view.byteLength > LIMITS.bytes) fail("TOO_LARGE", `${prefix}The binary has ${view.byteLength} bytes; the limit is ${LIMITS.bytes}.`);
  if ((options.metadataBytes ?? json.length) > LIMITS.metadata) fail("METADATA_SIZE", `${prefix}The JSON sidecar has more than ${LIMITS.metadata} bytes (16 MiB), the most it may have.`);
  let meta;
  try {
    meta = JSON.parse(json.charCodeAt(0) === 0xfeff ? json.slice(1) : json);
  } catch (error) {
    fail("INVALID_METADATA", `${prefix}The sidecar is not valid JSON (${error?.message ?? error}).`);
  }
  if (meta === null || typeof meta !== "object") fail("INVALID_METADATA", `${prefix}The sidecar must hold one JSON object.`);
  let dims;
  if (Object.hasOwn(meta, "spectraDimensions")) dims = meta.spectraDimensions;
  else if (Object.hasOwn(meta, "peakDimensions")) dims = meta.peakDimensions;
  else if (Object.hasOwn(meta, "Dimensions")) dims = { Shape: meta.Dimensions };
  else fail("INVALID_METADATA", `${prefix}The JSON must describe spectraDimensions, peakDimensions or Dimensions.`);
  if (dims === null || typeof dims !== "object" || !Object.hasOwn(dims, "Shape")) {
    fail("INVALID_METADATA", `${prefix}The dimension description must be one object with a Shape.`);
  }
  const shape = numbers(dims.Shape);
  if (!shape || !shape.length || shape.some((s) => !Number.isFinite(s) || s < 1 || !Number.isInteger(s))) {
    fail("INVALID_METADATA", `${prefix}Shape must be a list of positive whole numbers (the size of each dimension).`);
  }
  const total = shape.reduce((product, s) => product * s, 1);
  if (!Number.isFinite(total) || total > 2 ** 53 || total * 4 !== view.byteLength) {
    fail("SIZE_MISMATCH", `${prefix}The binary has ${view.byteLength} bytes; Shape [${shape.join(", ")}] needs ${total * 4} (float32). Nothing is padded or cut off.`);
  }
  let coordinates = [];
  if (Object.hasOwn(dims, "AxesCoords")) {
    const given = dims.AxesCoords;
    // A list of numbers is a column of single coordinates (num2cell by row);
    // a list with lists is one entry per dimension; anything else, none.
    if (typeof given === "number") coordinates = [[given]];
    else if (Array.isArray(given) && given.length) {
      coordinates = numbers(given) ? numbers(given).map((v) => [v]) : given.map((entry) => (entry === null ? [] : entry));
    }
  }
  const d = shape.length;
  const p = shape[d - 1];
  let axis = null;
  let axisProvided = false;
  if (coordinates.length >= d && !isEmpty(coordinates[coordinates.length - 1])) {
    axis = numbers(coordinates[d - 1]);
    axisProvided = true;
    if (!axis || axis.length !== p || axis.some((x) => !Number.isFinite(x))) {
      fail("INVALID_METADATA", `${prefix}The spectral coordinates (AxesCoords of the last dimension) must be ${p} finite numbers.`);
    }
  }
  const n = total / p;
  if (n > rowBudget) fail("TOO_LARGE", `${prefix}${n} spectra; the limit is ${LIMITS.rows}.`);
  if (total > cellBudget) fail("TOO_LARGE", `${prefix}${total} values: more than the ${LIMITS.cells} values a dataset may hold.`);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(p);
    for (let k = 0; k < p; k++) row[k] = view.getFloat32(4 * (i * p + k), true);
    rows.push(row);
  }
  const labels = (Object.hasOwn(dims, "Labels") ? texts(dims.Labels, d, "Labels", prefix) : null) ?? shape.map((_, k) => `Axis${k + 1}`);
  const units = (Object.hasOwn(dims, "Units") ? texts(dims.Units, d, "Units", prefix) : null) ?? shape.map(() => "");
  const dimensions = [];
  const values = [];
  for (let k = 0; k < d - 1; k++) {
    let list = Array.from({ length: shape[k] }, (_, j) => (/^channel/i.test(labels[k]) ? j : j + 1));
    const entry = coordinates[k];
    if (coordinates.length > k && !isEmpty(entry)) {
      if (count(entry) !== shape[k]) fail("INVALID_METADATA", `${prefix}The coordinates of dimension ${k + 1} (${labels[k]}) have ${count(entry)} values for its size ${shape[k]}.`);
      list = numbers(entry);
      if (!list || list.some((x) => !Number.isFinite(x))) fail("INVALID_METADATA", `${prefix}The coordinates of dimension ${k + 1} (${labels[k]}) must be finite numbers.`);
    }
    dimensions.push({ label: labels[k], unit: units[k], size: shape[k] });
    values.push(list);
  }
  // Row i's coordinate along dimension k: C order over the leading dimensions.
  const rowCoordinates = [];
  for (let i = 0; i < n; i++) {
    const at = [];
    let stride = n;
    for (let k = 0; k < d - 1; k++) {
      stride /= shape[k];
      at.push(values[k][Math.floor(i / stride) % shape[k]]);
    }
    rowCoordinates.push(at);
  }
  return {
    axis: axis ? Float64Array.from(axis) : Float64Array.from({ length: p }, (_, k) => k + 1),
    axisLabel: axisProvided ? labels[d - 1] : "Variable index",
    axisUnit: axisProvided ? units[d - 1] : "index",
    axisProvided,
    rows,
    shape,
    dimensions,
    coordinates: rowCoordinates,
    metadata: meta,
  };
}

// MAT files of level 5, written by the checks that need one with a certain
// content: the parts byte by byte, for files that are damaged or do harm
// (check_mat.mjs), and whole files from plain values, for made-up studies in
// the layout of PATworks' (check_example_studies.mjs). Numbers are doubles and
// texts have 8 bits. What the reader makes of such files is no evidence for the
// format: that comes from files that other programs wrote (check_mat.mjs, 1).

import { deflateSync } from "node:zlib";

export const [CELL, STRUCT, CHAR, DOUBLE, UINT8] = [1, 2, 4, 6, 9];

export const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
export const raw = (array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
export const ascii = (text) => new TextEncoder().encode(text);
/** An element: its type, its length, its bytes, and zeros up to a multiple of 8. */
export const element = (type, bytes) => join(raw(new Uint32Array([type, bytes.length])), bytes, new Uint8Array(-bytes.length & 7));
export const doubles = (values) => element(9, raw(new Float64Array(values)));
export const matrix = (kind, dims, name, ...parts) => element(14, join(element(6, raw(new Uint32Array([kind, 0]))), element(5, raw(new Int32Array(dims))), element(1, ascii(name)), ...parts));
export const packed = (bytes) => {
  const small = new Uint8Array(deflateSync(bytes, { level: 9 }));
  return join(raw(new Uint32Array([15, small.length])), small);
};
export const header = (text = "MATLAB 5.0 MAT-file, made by a check", offset = 0n, end = [0, 1, 73, 77]) => join(ascii(text.padEnd(116)), raw(new BigUint64Array([offset])), new Uint8Array(end));

/** The items of an array that stand row by row (the last index runs fastest), in MATLAB's order (the first one does). */
function byColumns(items, shape) {
  const steps = shape.map((_, axis) => shape.slice(axis + 1).reduce((a, b) => a * b, 1));
  return Array.from({ length: items.length }, (_, k) => {
    let at = 0;
    shape.forEach((size, axis) => {
      at += (k % size) * steps[axis];
      k = Math.floor(k / size);
    });
    return items[at];
  });
}

/**
 * A value as a matrix called `name`, from what readMAT() gives for it: a text,
 * a list of texts (the rows of a char matrix, filled up with blanks), a number,
 * { data, shape }, { cells, shape } and, for a struct, an object. Two short
 * ones: a list of numbers is a column, and a list of lists a matrix.
 */
export function valueOf(value, name = "") {
  if (typeof value === "string") return matrix(CHAR, [value ? 1 : 0, value.length], name, element(2, ascii(value)));
  if (typeof value === "number") return matrix(DOUBLE, [1, 1], name, doubles([value]));
  if (Array.isArray(value) && typeof value[0] === "string") {
    const width = Math.max(...value.map((text) => text.length));
    return matrix(CHAR, [value.length, width], name, element(2, Uint8Array.from(byColumns(value.flatMap((text) => [...ascii(text.padEnd(width))]), [value.length, width]))));
  }
  if (Array.isArray(value)) return valueOf({ data: value.flat(), shape: [value.length, value[0]?.length ?? 1] }, name);
  if (value.shape && value.data) return matrix(DOUBLE, value.shape, name, doubles(byColumns(value.data, value.shape)));
  if (value.shape && value.cells) return matrix(CELL, value.shape, name, ...byColumns(value.cells, value.shape).map((item) => valueOf(item)));
  const fields = Object.entries(value);
  return matrix(STRUCT, [1, 1], name, element(5, raw(new Int32Array([32]))), element(1, ascii(fields.map(([field]) => field.padEnd(32, "\0")).join(""))), ...fields.map(([, item]) => valueOf(item)));
}

/** A file with these variables, by name. */
export const matFile = (variables) => join(header(), ...Object.entries(variables).map(([name, value]) => packed(valueOf(value, name))));

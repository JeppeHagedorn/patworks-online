// MATLAB's .mat files: their variables as plain data (pw.datasets.readMAT).
// example-studies.js loads this file with the first one that is read. No DOM.
//
// Read are the files of level 5, which MATLAB writes with "-v6" and with "-v7"
// (its default), Octave with the same words and SciPy with savemat(). The
// format is a header of 128 bytes and then one element for each variable, as
// it is or packed with zlib; an element is its type, its length and its bytes,
// and a matrix is an element that holds others: its class, its size, its name,
// its values ("MAT-File Level 5 File Format", MathWorks). Files of version 7.3
// are HDF5, another format altogether, and are refused, as are version 4 and
// files with their bytes in reverse order.
//
// Nothing in a file is run and no class is looked up. No length or count of
// the file is believed: each is compared with the bytes that are left, and
// what is made of a file is counted, before room is made for it.

export const MAT_LIMITS = Object.freeze({
  bytes: 64e6, // the file
  unpacked: 256e6, // all its variables together: once as they are unpacked, once as what is made of them
  depth: 32, // cells in cells, structs in structs
});

/** A refusal. Its message goes on from "The file": "is damaged ...". */
export class MatError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MatError";
    this.code = code;
  }
}

const AGAIN = 'save it again in MATLAB with save("name.mat", "X", "y", "-v7"), where X and y are your variables';
const fail = (code, message) => {
  throw new MatError(code, message);
};
const damaged = (what) => fail("INVALID_MAT", `is damaged or no MAT file: ${what}`);
const endsEarly = (where) => damaged(`${where} ends before all of it is there (is the file cut short?)`);

// Types of an element, and the arrays that hold those with numbers.
const [MATRIX, COMPRESSED, UTF8, UTF16, UTF32] = [14, 15, 16, 17, 18];
const NUMBERS = { 1: Int8Array, 2: Uint8Array, 3: Int16Array, 4: Uint16Array, 5: Int32Array, 6: Uint32Array, 7: Float32Array, 9: Float64Array, 12: BigInt64Array, 13: BigUint64Array };
// Classes of a matrix. Those of numbers are double (6), single (7) and the integers up to uint64 (15).
const [CELL, STRUCT, OBJECT, CHAR, SPARSE, DOUBLE, UINT64, FUNCTION, OPAQUE] = [1, 2, 3, 4, 5, 6, 15, 16, 17];
const COMPLEX = 0x800;
const LOGICAL = 0x200;
/** What a value costs beside its numbers and letters: the objects that hold it. */
const VALUE = 256;

/** What may still be made: refuses before it is. `where` is the variable being read, for the messages. */
class Room {
  where = "the first variable";
  unpacked = MAT_LIMITS.unpacked;
  made = MAT_LIMITS.unpacked;
  take(kind, bytes) {
    this[kind] -= bytes;
    if (!(this[kind] >= 0)) fail("TOO_LARGE", `holds more than ${MAT_LIMITS.unpacked / 1e6} MB once it is unpacked; save fewer variables in it, or fewer rows`);
  }
}

/** The elements of a file or of a matrix, one after the other. */
class Elements {
  constructor(bytes, room, at = 0) {
    this.bytes = bytes;
    this.room = room;
    this.at = at;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get left() {
    return this.bytes.length - this.at;
  }
  next() {
    if (this.left < 8) endsEarly(this.room.where);
    let type = this.view.getUint32(this.at, true);
    let size = type >>> 16;
    let start = this.at + 4;
    let end = start + 4;
    if (size) {
      // A small one: length and type share the first four bytes, the rest is in the next four.
      type &= 0xffff;
      if (size > 4) damaged(`${this.room.where} has an element that is none`);
    } else {
      size = this.view.getUint32(start, true);
      start = end;
      end = start + size + (type === COMPRESSED ? 0 : -size & 7);
    }
    if (start + size > this.bytes.length) endsEarly(this.room.where);
    this.at = Math.min(end, this.bytes.length);
    return { type, bytes: this.bytes.subarray(start, start + size) };
  }
  /** The bytes of the next element, or of the one given, which must be a matrix. */
  matrix({ type, bytes } = this.next()) {
    if (type !== MATRIX) damaged(`${this.room.where} has an element of type ${type} where a matrix belongs`);
    return bytes;
  }
  /** The numbers of the next one, as they are stored. */
  numbers() {
    const { type, bytes } = this.next();
    const Kind = NUMBERS[type] ?? damaged(`${this.room.where} has an element of type ${type} where numbers belong`);
    const width = Kind.BYTES_PER_ELEMENT;
    if (bytes.length % width) damaged(`${this.room.where} has a number that is cut off`);
    return bytes.byteOffset % width ? new Kind(bytes.slice().buffer) : new Kind(bytes.buffer, bytes.byteOffset, bytes.length / width);
  }
  /** The next one as a name. */
  name() {
    return named(this.next().bytes);
  }
}

const named = (bytes) => {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
};

/** The values of an array in MATLAB's order (the first index runs fastest), put into `to` row by row (the last one does). */
function byRows(from, shape, to) {
  const steps = shape.map((_, axis) => shape.slice(0, axis).reduce((a, b) => a * b, 1));
  const place = shape.map(() => 0);
  let at = 0;
  for (let k = 0; k < to.length; k++) {
    to[k] = from[at];
    for (let axis = shape.length - 1; axis >= 0; axis--) {
      at += steps[axis];
      if (++place[axis] < shape[axis]) break;
      at -= steps[axis] * shape[axis];
      place[axis] = 0;
    }
  }
  return to;
}

/** Numbers of any class and any storage, as doubles; null when a 64-bit integer is no double. */
function doubles(stored) {
  if (!(stored instanceof BigInt64Array || stored instanceof BigUint64Array)) return stored;
  const out = new Float64Array(stored.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number(stored[i]);
    if (BigInt(out[i]) !== stored[i]) return null;
  }
  return out;
}

/** The text of a char matrix: one row a string, several a list of them; none is "". */
function text({ type, bytes }, shape, count, room) {
  const [rows] = shape;
  if (shape.length > 2) return { unsupported: `char with ${shape.length} dimensions` };
  if (type === UTF32) return { unsupported: "char in UTF-32" };
  room.take("made", 8 * count + (rows > 1 ? VALUE * rows : 0));
  const wrong = () => damaged(`${room.where} holds another number of letters than its size, ${shape.join(" x ")}`);
  let letters; // one for each place, in MATLAB's order
  if (type === UTF8) {
    const all = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    // (MATLAB counts a letter outside the first 65,536 as two, SciPy as one.)
    letters = all.length === count ? all : Array.from(all);
    if (letters.length !== count) wrong();
    if (rows <= 1) return all;
    return Array.from({ length: rows }, (_, r) => Array.from({ length: shape[1] }, (_, c) => letters[r + c * rows]).join(""));
  }
  if (type === 1 || type === 2) letters = Uint16Array.from(bytes);
  else if (type === 4 || type === UTF16) letters = new Uint16Array(bytes.slice().buffer, 0, bytes.length >> 1);
  else damaged(`${room.where} has text in an element of type ${type}`);
  if (letters.length !== count) wrong();
  const decoder = new TextDecoder("utf-16le", { ignoreBOM: true });
  if (rows <= 1) return decoder.decode(letters);
  return Array.from({ length: rows }, (_, r) => decoder.decode(Uint16Array.from({ length: shape[1] }, (_, c) => letters[r + c * rows])));
}

/** A matrix as { name, value }: see readMat() for the values. */
function matrix(bytes, room, depth = 0) {
  if (depth > MAT_LIMITS.depth) fail("MAT_UNSUPPORTED", `nests cells or structs more than ${MAT_LIMITS.depth} deep`);
  room.take("made", VALUE);
  if (!bytes.length) return { name: "", value: { data: new Float64Array(0), shape: [0, 0] } };
  const parts = new Elements(bytes, room);
  const flags = Number(parts.numbers()[0] ?? 0);
  const kind = flags & 0xff;
  if (kind === OPAQUE) {
    // An object of today's MATLAB (string, table, datetime ...): its name, its system, its class.
    const name = parts.name();
    parts.name();
    return { name, value: { unsupported: parts.name() } };
  }
  const shape = Array.from(parts.numbers(), Number);
  if (shape.length < 2 || shape.length > 32 || shape.some((d) => !(Number.isInteger(d) && d >= 0 && d < 2 ** 31))) damaged(`${room.where} has no size that can be`);
  const count = shape.reduce((a, b) => a * b, 1);
  const name = parts.name();
  if (depth === 0 && name) room.where = `the variable ${name}`;
  const inside = () => matrix(parts.matrix(), room, depth + 1).value;
  const say = (value) => ({ name, value });

  if (kind === CELL) {
    if (8 * count > parts.left) endsEarly(room.where);
    return say({ cells: byRows(Array.from({ length: count }, inside), shape, new Array(count)), shape });
  }
  if (kind === STRUCT || kind === OBJECT) {
    const type = kind === OBJECT ? parts.name() : null;
    const width = Number(parts.numbers()[0] ?? 0);
    const list = parts.next().bytes;
    if (list.length && !(Number.isInteger(width) && width > 0 && list.length % width === 0)) damaged(`${room.where} has names of fields that cannot be read`);
    const fields = [];
    for (let at = 0; at < list.length; at += width) {
      room.take("made", VALUE);
      fields.push(named(list.subarray(at, at + width)));
    }
    if (8 * count * fields.length > parts.left) endsEarly(room.where);
    const item = () => {
      room.take("made", VALUE);
      const fresh = Object.create(null);
      for (const field of fields) fresh[field] = inside();
      return fresh;
    };
    // (Items without any field take no room in the file, so their number is not to be trusted: the size alone says it.)
    const value = count === 1 ? item() : { items: fields.length ? byRows(Array.from({ length: count }, item), shape, new Array(count)) : [], shape };
    return say(kind === OBJECT ? { class: type, fields: value } : value);
  }
  if (kind === CHAR) return say(text(parts.left ? parts.next() : { type: UTF16, bytes: new Uint8Array(0) }, shape, count, room));
  if (kind === SPARSE) return say({ unsupported: "sparse" });
  if (kind === FUNCTION) return say({ unsupported: "function_handle" });
  if (kind < DOUBLE || kind > UINT64) return say({ unsupported: `class ${kind}` });
  if (flags & COMPLEX) return say({ unsupported: "complex" });
  const stored = parts.left ? parts.numbers() : [];
  if (stored.length !== count) damaged(`${room.where} holds ${stored.length} numbers where its size, ${shape.join(" x ")}, needs ${count}`);
  room.take("made", 8 * count);
  const values = doubles(stored);
  if (!values) return say({ unsupported: "64-bit integers beyond 2^53, which a number here cannot hold" });
  return say({ data: byRows(values, shape, new Float64Array(count)), shape, ...(flags & LOGICAL ? { logical: true } : {}) });
}

/** The bytes of a packed element, counted while they come. */
async function unpack(bytes, room) {
  if (typeof DecompressionStream !== "function") fail("MAT_UNSUPPORTED", 'is compressed, and this browser cannot unpack it (Safari 16.4 or later can). Save it in MATLAB with "-v6" instead of "-v7"');
  const pieces = [];
  let size = 0;
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      room.take("unpacked", value.length);
      size += value.length;
      pieces.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    if (error instanceof MatError) throw error;
    damaged(`${room.where} cannot be unpacked (is the file cut short?)`);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

const HDF5 = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

/** Check the header. Gives the place of the "subsystem", where MATLAB keeps what is in its objects; 0 when there is none. */
function subsystemOf(bytes) {
  const { length } = bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 116));
  const newer = head.startsWith("MATLAB 7.3") || (bytes[125] === 2 && bytes[126] === 73) || [0, 512].some((at) => HDF5.every((b, k) => bytes[at + k] === b));
  if (newer) fail("MAT_UNSUPPORTED", `is a MAT file of version 7.3, which is not read here; ${AGAIN}`);
  const order = length < 128 ? "" : String.fromCharCode(bytes[126], bytes[127]);
  if (order === "MI") fail("MAT_UNSUPPORTED", `was written on a computer that keeps its bytes in the opposite order, which is not read here; ${AGAIN}`);
  if (order !== "IM") {
    // Version 4 has no header: five whole numbers about the first matrix (its type, rows, columns, whether it is complex, the length of its name).
    const [type, rows, cols, imaginary, letters] = length < 20 ? [-1] : [0, 4, 8, 12, 16].map((at) => view.getInt32(at, true));
    const old = type >= 0 && type <= 52 && type % 10 <= 2 && rows >= 0 && cols >= 0 && (imaginary === 0 || imaginary === 1) && letters > 0 && letters <= 64;
    if (old) fail("MAT_UNSUPPORTED", `is a MAT file of version 4, which is not read here; ${AGAIN}`);
    damaged(length ? "it does not begin as one" : "it is empty");
  }
  if (view.getUint16(124, true) !== 0x100) damaged("its header names a version that is not known");
  // (Zeros mean that there is none, and so do blanks or the end of a long text: as a number these are larger than any file.)
  const place = Number(view.getBigUint64(116, true));
  if (place === 0 || place > Number.MAX_SAFE_INTEGER) return 0;
  if (place < 128 || place >= length) damaged("a part that its header names is not there (is the file cut short?)");
  return place;
}

/**
 * The variables of a MAT file, by name (an object without a prototype):
 *   numbers of any class  { data: Float64Array, shape }, row by row, also for
 *                         one number; logical ones have `logical: true`
 *   char                  a text; several rows are a list of texts
 *   cell                  { cells: [values], shape }, row by row
 *   struct                an object; an array of them { items, shape }
 *   an old-style object   { class, fields }, its fields as those of a struct
 *   anything else         { unsupported: what it is }, so that the rest opens
 * Throws a MatError.
 */
export async function readMat(bytes) {
  if (bytes.length > MAT_LIMITS.bytes) fail("TOO_LARGE", `holds ${(bytes.length / 1e6).toFixed(1)} MB; the limit is ${MAT_LIMITS.bytes / 1e6} MB`);
  const subsystem = subsystemOf(bytes);
  const room = new Room();
  const parts = new Elements(bytes, room, 128);
  const variables = Object.create(null);
  let passed = subsystem === 0;
  while (parts.left) {
    const { at } = parts;
    let part = parts.next();
    if (at === subsystem) {
      passed = true; // (what is in its strings and tables is not read yet)
      continue;
    }
    if (part.type === COMPRESSED) {
      const inner = new Elements(await unpack(part.bytes, room), room);
      part = inner.next();
      if (inner.left) damaged(`${room.where} has more in it than one matrix`);
    }
    const { name, value } = matrix(parts.matrix(part), room);
    if (name) variables[name] = value;
    room.where = `what follows the variable ${name}`;
  }
  if (!passed) damaged("the part that its header names is not where it says");
  if (!Object.keys(variables).length) damaged("it holds no variable (is the file cut short?)");
  return variables;
}

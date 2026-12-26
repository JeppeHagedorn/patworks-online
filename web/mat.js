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
const [CELL, STRUCT, OBJECT, CHAR, SPARSE, DOUBLE, UINT8, UINT64, FUNCTION, OPAQUE] = [1, 2, 3, 4, 5, 6, 9, 15, 16, 17];
const COMPLEX = 0x800;
const LOGICAL = 0x200;
/** What a value costs beside its numbers and letters: the objects that hold it. */
const VALUE = 256;

/** What may still be made: refuses before it is. `where` is the variable being read, for the messages, and `strings` looks up the texts of a string (stringsOf). */
class Room {
  where = "the first variable";
  strings = null;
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
  /** The bytes of the next element, which must be a matrix. */
  matrix() {
    return matrixIn(this.next(), this.room);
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

/** The bytes of an element that must be a matrix. */
function matrixIn({ type, bytes }, room) {
  if (type !== MATRIX) damaged(`${room.where} has an element of type ${type} where a matrix belongs`);
  return bytes;
}

const named = (bytes) => {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
};

/** The size of an array, as the file says it. */
function sized(shape, room) {
  if (shape.length < 2 || shape.length > 32 || shape.some((d) => !(Number.isInteger(d) && d >= 0 && d < 2 ** 31))) damaged(`${room.where} has no size that can be`);
  return shape;
}
const product = (shape) => shape.reduce((a, b) => a * b, 1);

/** The values of an array in MATLAB's order (the first index runs fastest), put into `to` row by row (the last one does). */
function byRows(from, shape, to) {
  const steps = shape.map((_, axis) => product(shape.slice(0, axis)));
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
  if (type === UTF8 && bytes.length) {
    const all = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    // (MATLAB counts a letter outside the first 65,536 as two, SciPy as one.)
    letters = all.length === count ? all : Array.from(all);
    if (letters.length !== count) wrong();
    if (rows <= 1) return all;
    return Array.from({ length: rows }, (_, r) => Array.from({ length: shape[1] }, (_, c) => letters[r + c * rows]).join(""));
  }
  // (Some files have the size of a text and none of its letters. As in SciPy these are blanks then, and the file is not damaged.)
  if (!bytes.length) letters = new Uint16Array(count).fill(32);
  else if (type === 1 || type === 2) letters = Uint16Array.from(bytes);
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
    if (depth === 0 && name) room.where = `the variable ${name}`;
    const system = parts.name();
    const type = parts.name();
    const value = system === "MCOS" && type === "string" && room.strings ? room.strings(matrix(parts.matrix(), room, depth).value) : undefined;
    return { name, value: value === undefined ? { unsupported: type } : value };
  }
  const shape = sized(Array.from(parts.numbers(), Number), room);
  const count = product(shape);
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
    const fields = new Set();
    const again = new Map(); // (MATLAB has no two fields of one name, but other programs write them. As in SciPy, a, a and a are a, _1_a and _2_a.)
    for (let at = 0; at < list.length; at += width) {
      room.take("made", VALUE);
      const field = named(list.subarray(at, at + width));
      let own = field;
      while (fields.has(own)) {
        again.set(field, (again.get(field) ?? 0) + 1);
        own = `_${again.get(field)}_${field}`;
      }
      fields.add(own);
    }
    if (8 * count * fields.size > parts.left) endsEarly(room.where);
    const item = () => {
      room.take("made", VALUE);
      const fresh = Object.create(null);
      for (const field of fields) fresh[field] = inside();
      return fresh;
    };
    // (Items without any field take no room in the file, so their number is not to be trusted: the size alone says it.)
    const value = count === 1 ? item() : { items: fields.size ? byRows(Array.from({ length: count }, item), shape, new Array(count)) : [], shape };
    return say(kind === OBJECT ? { class: type, fields: value } : value);
  }
  if (kind === CHAR) return say(text(parts.left || count ? parts.next() : { type: UTF16, bytes: new Uint8Array(0) }, shape, count, room));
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

const MISSING = 0xffffffffffffffffn;

/**
 * How the texts of the strings of a file are looked up: a function from the
 * six numbers that stand in the place of a string array (a mark, its size as
 * an object, which is 1 x 1, the number of the object and that of its class) to
 * its value, or to undefined when they are kept in a way that is not known
 * here; null when the file has none.
 *
 * MATLAB keeps what its objects hold in one part of the file, the "subsystem"
 * (`bytes` is its matrix, of class uint8): a MAT file in itself, with a struct,
 * whose field MCOS is an object FileWrapper__, which is a cell. The first cell
 * holds, in bytes, a version (4), the number of names, the places of eight
 * tables, the names, and the tables: 16 bytes for each class, lists of saved
 * properties, 24 bytes for each object. The third cell and those after it are
 * the values of the properties. A string array is an object of class "string"
 * with one property, "any": whole numbers of 64 bits, namely 1, the number of
 * dimensions, the size, the length of each text (all ones: missing), and the
 * texts, in UTF-16. MathWorks' description of the format leaves this out; it
 * agrees with the package mat-io (tools/make_mat_fixtures.py).
 */
function stringsOf(bytes, room) {
  /** A matrix up to its values: its class and its size (none in an object). */
  const opened = (from) => {
    if (!from.length) return { kind: 0 };
    const parts = new Elements(from, room);
    const kind = Number(parts.numbers()[0] ?? 0) & 0xff;
    const shape = kind === OPAQUE ? null : sized(Array.from(parts.numbers(), Number), room);
    parts.next(); // (its name)
    return { kind, shape, parts };
  };
  const outer = opened(bytes);
  const file = outer.kind === UINT8 && outer.parts.left ? outer.parts.next().bytes : [];
  if (file.length <= 8 || file[1] !== 1 || String.fromCharCode(file[2], file[3]) !== "IM") return null;
  const { kind, shape, parts } = opened(new Elements(file, room, 8).matrix());
  if (kind !== STRUCT || product(shape) !== 1) return null;
  const width = Number(parts.numbers()[0] ?? 0);
  const list = parts.next().bytes;
  let wrapper = null;
  for (let at = 0; width > 0 && at < list.length && !wrapper; at += width) {
    const value = parts.matrix();
    if (named(list.subarray(at, at + width)) === "MCOS") wrapper = opened(value);
  }
  if (wrapper?.kind !== OPAQUE || wrapper.parts.name() !== "MCOS" || wrapper.parts.name() !== "FileWrapper__") return null;
  const inside = opened(wrapper.parts.matrix());
  if (inside.kind !== CELL) return null;
  // Where each cell begins: what is in it is looked at only when a string needs it.
  const cells = product(inside.shape);
  if (8 * cells > inside.parts.left) endsEarly(room.where);
  room.take("made", 8 * cells);
  const starts = new Float64Array(cells);
  for (let k = 0; k < cells; k++) {
    starts[k] = inside.parts.at;
    inside.parts.matrix();
  }
  const cell = (k) => (k < cells ? opened(new Elements(inside.parts.bytes, room, starts[k]).matrix()) : damaged(`${room.where} has a string whose text is not there`));
  const first = cells ? cell(0) : {};
  if (first.kind !== UINT8) return null;
  const table = first.parts.next().bytes;
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const number = (at) => (at + 4 <= table.length ? view.getUint32(at, true) : damaged(`${room.where} has a list of objects that ends early`));
  if (number(0) !== 4) return null;
  const [classes, saved, objects, objectsEnd] = [8, 12, 16, 20].map(number);
  const names = [""]; // (they count from 1)
  for (let at = 40; names.length <= number(4); ) {
    const end = table.indexOf(0, at);
    if (end < 0) damaged(`${room.where} has a list of names that ends early`);
    room.take("made", VALUE);
    names.push(named(table.subarray(at, end)));
    at = end + 1;
  }
  // Where each list of saved properties begins: their number, then three numbers for each, up to a multiple of 8 bytes.
  const lists = [];
  for (let at = saved; at < objects; at += Math.ceil((4 + 12 * number(at)) / 8) * 8) {
    room.take("made", 8);
    lists.push(at);
  }

  return ({ data }) => {
    const [mark, axes, rows, cols, id] = data ?? [];
    if (mark !== 0xdd000000 || axes !== 2 || rows !== 1 || cols !== 1 || data.length !== 6) return undefined;
    const object = objects + 24 * id;
    if (!(id > 0 && object + 24 <= objectsEnd)) damaged(`${room.where} has a string that is not in the list of objects`);
    const type = classes + 16 * number(object);
    const properties = lists[number(object + 12)];
    if (number(type) !== 0 || names[number(type + 4)] !== "string" || !properties || number(properties) !== 1) return undefined;
    if (names[number(properties + 4)] !== "any" || number(properties + 8) !== 1) return undefined;
    const value = cell(2 + number(properties + 12));
    const words = value.kind === UINT64 && value.parts.left ? value.parts.numbers() : [];
    return words instanceof BigUint64Array && words[0] === 1n ? texts(words) : undefined;
  };

  /** The texts of a string array, from the numbers it is saved as: one a text, several { data, shape }, row by row. */
  function texts(words) {
    const size = sized(Array.from(words.subarray(2, 2 + Math.min(33, Number(words[1] ?? 0))), Number), room);
    const count = product(size);
    const from = 2 + size.length;
    if (size.length !== Number(words[1]) || !(from + count <= words.length)) damaged(`${room.where} has a string of fewer texts than its size, ${size.join(" x ")}`);
    const letters = new Uint16Array(words.buffer, words.byteOffset + 8 * (from + count), 4 * (words.length - from - count));
    room.take("made", VALUE * count + 2 * letters.length);
    const decoder = new TextDecoder("utf-16le", { ignoreBOM: true });
    let at = 0;
    const all = Array.from({ length: count }, (_, k) => {
      const length = words[from + k];
      if (length === MISSING) return null;
      const start = at;
      at += Number(length);
      if (at > letters.length) damaged(`${room.where} has a string that ends early`);
      return decoder.decode(letters.subarray(start, at));
    });
    return count === 1 ? all[0] : { data: byRows(all, size, new Array(count)), shape: size };
  }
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

/** The matrix that an element of the file is, or holds packed. */
async function matrixOf(part, room) {
  let element = part;
  if (part.type === COMPRESSED) {
    const inner = new Elements(await unpack(part.bytes, room), room);
    element = inner.next();
    if (inner.left) damaged(`${room.where} has more in it than one matrix`);
  }
  return matrixIn(element, room);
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
    // Version 4 has no header: five whole numbers about the first matrix (its type, rows, columns, whether it is complex, the length of its name), in
    // the order of bytes of the computer that wrote it. The thousands of the type say which that was: 0 is a PC, 1 a Sun, up to 4 for others.
    const old = length >= 20 && [true, false].some((little) => {
      const [type, rows, cols, imaginary, letters] = [0, 4, 8, 12, 16].map((at) => view.getInt32(at, little));
      return type >= 0 && type < 5000 && type % 1000 <= 52 && type % 10 <= 2 && rows >= 0 && cols >= 0 && (imaginary === 0 || imaginary === 1) && letters > 0 && letters <= 64;
    });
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
 *   string                a text; several are { data: [texts], shape }, row by
 *                         row; a missing one is null
 *   cell                  { cells: [values], shape }, row by row
 *   struct                an object; an array of them { items, shape }; a
 *                         name that several fields have is a, _1_a, _2_a
 *   an old-style object   { class, fields }, its fields as those of a struct
 *   anything else         { unsupported: what it is }, so that the rest opens
 * Throws a MatError.
 */
export async function readMat(bytes) {
  if (bytes.length > MAT_LIMITS.bytes) fail("TOO_LARGE", `holds ${(bytes.length / 1e6).toFixed(1)} MB; the limit is ${MAT_LIMITS.bytes / 1e6} MB`);
  const subsystem = subsystemOf(bytes);
  const room = new Room();
  if (subsystem) {
    // It stands after the variables, and is read before them.
    room.where = "the part that its header names";
    const all = new Elements(bytes, room, 128);
    while (all.at < subsystem) all.next();
    if (all.at !== subsystem) damaged(`${room.where} is not where it says`);
    room.strings = stringsOf(await matrixOf(all.next(), room), room);
    room.where = "the first variable";
  }
  const parts = new Elements(bytes, room, 128);
  const variables = Object.create(null);
  while (parts.left) {
    const { at } = parts;
    const part = parts.next();
    if (at === subsystem) continue;
    const { name, value } = matrix(await matrixOf(part, room), room);
    if (name) variables[name] = value;
    room.where = `what follows the variable ${name}`;
  }
  if (!Object.keys(variables).length) damaged("it holds no variable (is the file cut short?)");
  return variables;
}

// One entry of the blind-mode log or the curation log: signing, cleaning,
// order, merging two logs, taking in a file's, and the exclusions that a log
// gives when it is replayed. Also the keys and the cleaning of a split
// chosen in the page. Nothing here is drawn or stored (but for the key that
// signs, kept in this browser); records.js stores the logs.

import { isPreprocessToken, canonicalPreprocess } from "./analysis.js";
import { info, state, study } from "./page-state.js";

// The file with other columns chosen is another study (fileKeyOf). While one of them hides its test set, the others open hidden
// (switchStudy), and their log says so with this: nothing was seen.
export const HIDDEN_HOW = "opened with its test results hidden, as they are with other columns of the file";
const EXPOSURE_KINDS = new Set([
  "locked",
  "seen after locking",
  "seen without locking",
  "blind mode switched off",
  "script run while blind (a script can read test results)",
  "shown by opening a saved analysis",
  // Curation decided once test results had been seen (shown now, or earlier).
  "sample excluded after test results were seen",
  "sample restored after test results were seen",
  "variables excluded after test results were seen",
  "variables restored after test results were seen",
  // A summary of earlier entries, which are kept in full in a saved analysis
  // (this study, Save analysis) or a downloaded log file (another study).
  "earlier entries summarised (kept in full in a saved analysis)",
  "earlier entries summarised (kept in full in a downloaded log file)",
  // A calibration/test split chosen (or left) in the page once test results
  // of the file had been seen; only in a split's own record (see the split section).
  "split changed after test results were seen",
  HIDDEN_HOW,
]);
export const SUMMARY_HOW = "earlier entries summarised (kept in full in a saved analysis)";
export const SUMMARY_KINDS = new Set([SUMMARY_HOW, "earlier entries summarised (kept in full in a downloaded log file)"]);
/** Did this browser lock (an own "locked" entry, or a summary that says so)? */
export const lockedHere = (log = state.exposures) => log.some((e) => isOwn(e) && (e.how === "locked" || (SUMMARY_KINDS.has(e.how) && e.key.startsWith("summary|locked|"))));
// A file's entries dated more than this ahead of this device's clock are
// marked so (a colleague's clock may run fast); they are taken all the same.
const FUTURE_SLACK_MS = 24 * 3600 * 1000;
// Ids up to this length are logged (and so can be excluded).
export const MAX_ID = 300;
// Copied entries (from saved analyses) this browser keeps per study, in
// characters of storage; a file that would go beyond is refused. Its own
// entries have no limit.
export const COPIED_BUDGET = 500000;

// ------------------------------------------------------------ entry integrity
//
// Every entry this browser records is signed: HMAC-SHA256 under a secret of
// 32 random bytes kept in this browser's storage and never written into any
// file. An entry that a file brings back counts as this browser's own only
// if its signature verifies; any edit, or an entry made elsewhere, is a
// copied entry, and copied entries never decide what is excluded, the order
// of entries, whether test results were seen, or what this browser logs.
let secretBytes = null;
/**
 * This browser's secret, or null. With `create`, one is made and stored if
 * there is none; if it cannot be stored, none is used (an entry signed with
 * a key no later page has would never verify again).
 */
export function secret({ create = false } = {}) {
  if (secretBytes) return secretBytes;
  const stored = readRaw("patworks-online:secret");
  if (/^[0-9a-f]{64}$/.test(stored ?? "")) {
    secretBytes = Uint8Array.from(stored.match(/../g), (h) => parseInt(h, 16));
    return secretBytes;
  }
  if (!create) return null;
  const fresh = hexOf(crypto.getRandomValues(new Uint8Array(32)));
  try {
    localStorage.setItem("patworks-online:secret", fresh);
  } catch {
    return null;
  }
  secretBytes = Uint8Array.from(fresh.match(/../g), (h) => parseInt(h, 16));
  return secretBytes;
}

/** HMAC-SHA256 (RFC 2104) of a text under a key, in hex. */
export function hmacHex(text, keyBytes) {
  const key = new Uint8Array(64);
  key.set(keyBytes);
  const message = new TextEncoder().encode(text);
  const inner = new Uint8Array(64 + message.length);
  for (let i = 0; i < 64; i++) inner[i] = key[i] ^ 0x36;
  inner.set(message, 64);
  const outer = new Uint8Array(96);
  for (let i = 0; i < 64; i++) outer[i] = key[i] ^ 0x5c;
  outer.set(sha256Sync(inner), 64);
  return hexOf(sha256Sync(outer));
}

/** What a signature covers: the study and every field that means something, in a fixed order. */
const canonical = (entry, studyKey) =>
  JSON.stringify(
    entry.how !== undefined
      ? ["exposure", studyKey, entry.at, entry.seq ?? null, entry.how, entry.model, entry.key]
      : entry.split !== undefined
        ? // A split chosen in the page (its own tag: no other entry has these fields; see the split section).
          ["split", studyKey, entry.at, entry.seq ?? null, entry.action, entry.reason, entry.testSeen, entry.file ?? null, entry.split, entry.to ?? null, entry.previewed ?? null, entry.chosenAgain ?? null]
        : [
          "curation", studyKey, entry.at, entry.seq ?? null, entry.action, entry.id ?? null, entry.range ?? null, entry.reason, entry.testSeen, entry.file ?? null,
          entry.excluded ?? null, entry.ranges ?? null, entry.covers ?? null,
        ],
  );
/**
 * A new entry of this browser, cleaned as it will be stored and then
 * signed (so it verifies again whenever it comes back); unsigned when no
 * secret can be stored. Null when it is malformed.
 */
export function signEntry(entry, { studyKey = info().key } = {}) {
  const clean = entry.how !== undefined ? cleanEntry(entry) : cleanCurationEntry(entry);
  if (!clean) return null;
  const key = secret({ create: true });
  if (!key) return clean;
  const out = { ...clean, mac: hmacHex(canonical(clean, studyKey), key) };
  cleaned.add(out);
  return out;
}
/** Does an entry carry this browser's signature, for this study? */
function verifies(entry, studyKey = info().key) {
  const key = secret();
  return Boolean(key) && typeof entry.mac === "string" && entry.mac === hmacHex(canonical(entry, studyKey), key);
}

export const cleanTime = (at) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : null);

/**
 * Where a log entry came from, kept with it: `imported` names the saved
 * analysis it was copied from (absent: recorded in this browser), `conflict`
 * marks a copied entry whose time and subject match an entry this browser
 * holds but whose content differs, `ahead` one dated more than a day ahead
 * of this device's clock; `mac` is the signature of the browser that made it.
 */
function withProvenance(clean, entry) {
  // Any string marks a copied entry, even an empty one (a file without a name).
  if (typeof entry.imported === "string" || entry.imported === true) clean.imported = (typeof entry.imported === "string" && cleanReason(entry.imported)) || "a file without a name";
  if (clean.imported && entry.conflict === true) clean.conflict = true;
  if (clean.imported && entry.ahead === true) clean.ahead = true;
  if (Number.isSafeInteger(entry.seq) && entry.seq > 0) clean.seq = entry.seq;
  if (typeof entry.mac === "string" && /^[0-9a-f]{64}$/.test(entry.mac)) clean.mac = entry.mac;
  return clean;
}

/** Where an entry sorts: an own entry by its sequence number, a copied one (and an old own one) by its time. */
export const orderOf = (entry) => (entry.imported ? Date.parse(entry.at) : (entry.seq ?? Date.parse(entry.at)));
export const byOrder = (a, b) => orderOf(a) - orderOf(b) || a.at.localeCompare(b.at);
export const isOwn = (entry) => !entry.imported;

/**
 * A sequence number for a new entry of this browser: after every own entry
 * it holds, even if the clock has gone back, so the exclusions replay in the
 * order the decisions were made. Copied entries never count.
 */
export function nextSeq(...logs) {
  let held = 0;
  for (const log of logs) for (const entry of log ?? []) if (isOwn(entry) && Number.isSafeInteger(orderOf(entry))) held = Math.max(held, orderOf(entry));
  const next = Math.max(Date.now(), held + 1);
  return Number.isSafeInteger(next) ? next : Date.now();
}

const dateFormat = new Intl.DateTimeFormat([], { dateStyle: "short", timeStyle: "short" });
export const shortTime = (iso) => (iso ? dateFormat.format(new Date(iso)) : "");

export const provenanceText = (entry) =>
  entry.imported
    ? ` (from ${entry.imported}` +
      `${entry.mac ? "; recorded by another browser, or by this one before its storage was cleared, or changed since" : ""}` +
      `${entry.ahead ? "; dated ahead of this device's clock" : ""}` +
      `${entry.conflict ? "; differs from this browser's entry of the same time, which is kept" : ""})`
    : "";

/** A log entry as stored, or null when it is malformed. */
export function cleanEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const at = cleanTime(entry.at);
  const how = typeof entry.how === "string" && EXPOSURE_KINDS.has(entry.how) ? entry.how : null;
  const model = typeof entry.model === "string" && entry.model.length <= 300 ? entry.model : null;
  const key = typeof entry.key === "string" && entry.key.length <= 300 ? entry.key : "";
  return at && how && model ? withProvenance({ at, how, model, key }, entry) : null;
}

/** Entries without where they came from: two copies of one record compare equal. */
const contentKeys = new WeakMap();
export const contentOf = (entry) => {
  let key = contentKeys.get(entry);
  if (key === undefined) {
    const { imported, conflict, ahead, ...rest } = entry;
    key = JSON.stringify(rest);
    contentKeys.set(entry, key);
  }
  return key;
};
const fullKeys = new WeakMap();
export const fullKeyOf = (entry) => {
  let key = fullKeys.get(entry);
  if (key === undefined) {
    key = JSON.stringify(entry);
    fullKeys.set(entry, key);
  }
  return key;
};

/**
 * Logs held in this browser (storage, other tabs, memory) merged: every
 * entry once, oldest first. Nothing is dropped. Entries already cleaned
 * (from this page) are not cleaned again.
 */
const cleaned = new WeakSet();
function mergeHeld(logs, clean) {
  const byContent = new Map();
  for (const log of logs) {
    for (const raw of Array.isArray(log) ? log : []) {
      let entry = raw;
      if (!cleaned.has(raw)) {
        entry = clean(raw);
        if (!entry) continue;
        cleaned.add(entry);
      }
      const key = fullKeyOf(entry);
      if (!byContent.has(key)) byContent.set(key, entry);
    }
  }
  return [...byContent.values()].sort(byOrder);
}

/** The union of exposure logs held in this browser, oldest first. */
export const mergeLogs = (...logs) => mergeHeld(logs, cleanEntry);

/**
 * The signatures among a file's entries that verify as this browser's own
 * for the study on screen, found without blocking the page: entries whose
 * content is already held need no check, the rest are checked with
 * WebCrypto's HMAC (native, asynchronous), or in chunks that yield when it
 * is missing.
 */
export async function ownSignatures(incoming, clean, held) {
  const key = secret();
  const out = new Set();
  if (!key || !Array.isArray(incoming)) return out;
  const contents = new Set(held.map(contentOf));
  const candidates = [];
  for (const raw of incoming) {
    if (!raw || typeof raw !== "object" || typeof raw.mac !== "string") continue;
    const entry = clean({ ...raw, imported: undefined, conflict: undefined, ahead: undefined });
    if (entry?.mac && !contents.has(contentOf(entry))) candidates.push(entry);
  }
  const studyKey = info().key;
  let cryptoKey = null;
  try {
    cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    cryptoKey = null;
  }
  const encoder = new TextEncoder();
  for (let start = 0; start < candidates.length; start += 2000) {
    const chunk = candidates.slice(start, start + 2000);
    if (cryptoKey) {
      const macs = await Promise.all(chunk.map((entry) => crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(canonical(entry, studyKey)))));
      chunk.forEach((entry, i) => hexOf(new Uint8Array(macs[i])) === entry.mac && out.add(entry.mac));
    } else {
      chunk.forEach((entry) => verifies(entry, studyKey) && out.add(entry.mac));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return out;
}

/**
 * Add a saved analysis's log to the log this browser holds. Held entries
 * never change. A file entry whose signature verifies under this browser's
 * secret is its own again (restored as it was recorded). Every other entry
 * is a copied entry, named after the file: added beside a held entry with
 * the same time and subject but other content (marked as a conflict),
 * marked when dated more than a day ahead of this device's clock. A log with
 * an entry this page cannot read is refused (`problem`).
 */
export function importLog(held, incoming, { clean, identity, from, what, ownMacs = null }) {
  const out = held.slice();
  const contents = new Set(held.map(contentOf));
  const identities = new Set(held.filter(isOwn).map(identity));
  const now = Date.now();
  const added = [];
  const covered = coveredUpTo(held);
  if (incoming !== undefined && incoming !== null && !Array.isArray(incoming)) return { problem: `its ${what} is not a list` };
  for (const raw of incoming ?? []) {
    const entry = raw && typeof raw === "object" ? clean({ ...raw, imported: undefined, conflict: undefined, ahead: undefined }) : null;
    if (!entry) return { problem: `its ${what} holds an entry this page cannot read` };
    const content = contentOf(entry);
    if (contents.has(content)) continue;
    contents.add(content);
    let kept;
    if (ownMacs ? ownMacs.has(entry.mac) : verifies(entry)) {
      // This browser's own; already summarised (not after its latest summary): kept in the file only.
      if (orderOf(entry) <= covered) continue;
      kept = entry;
    } else {
      const conflict = identities.has(identity(entry));
      kept = { ...entry, imported: from, ...(conflict ? { conflict: true } : {}), ...(Date.parse(entry.at) > now + FUTURE_SLACK_MS ? { ahead: true } : {}) };
    }
    out.push(kept);
    added.push(kept);
  }
  out.sort(byOrder);
  return { log: out, added };
}
export const exposureIdentity = (entry) => `${entry.at}|${entry.key}|${entry.how}`;
export const curationIdentity = (entry) => `${entry.at}|${entry.action}|${entry.id ?? entry.range?.join("-") ?? entry.covers?.seq ?? (entry.split ? splitDigest(entry.split.testIds) : undefined)}`;

/** The sequence number up to which this browser's own entries of a log are summarised (0: none). */
export function coveredUpTo(log) {
  let upTo = 0;
  for (const entry of log) {
    if (!isOwn(entry)) continue;
    if (entry.action === "summary") upTo = Math.max(upTo, entry.covers.seq);
    else if (SUMMARY_KINDS.has(entry.how)) upTo = Math.max(upTo, Number(/^summary\|\w+\|(\d+)\|/.exec(entry.key)?.[1] ?? 0));
  }
  return upTo;
}

/** Characters of storage the copied entries of these logs take. */
export const copiedSize = (...logs) => logs.reduce((total, log) => total + log.reduce((t, e) => t + (e.imported ? fullKeyOf(e).length + 1 : 0), 0), 0);

export function readJson(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
export const readRaw = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/**
 * Whether two blind-mode keys name the same model: equal once their
 * preprocessing token (the first field) is spelt canonically. An entry an
 * earlier page logged for a link such as ?pre=sg(015,2,1) matches the same
 * model now keyed "sg(15,2,1)|…".
 */
export function sameModelKey(a, b) {
  const canonical = (key) => {
    const [token, ...rest] = String(key ?? "").split("|");
    return [canonicalPreprocess(token) ?? token, ...rest].join("|");
  };
  return a === b || canonical(a) === canonical(b);
}

// "split applied" and "split left" are kept only in the record of a split chosen in the page (see the split section of app.js).
const CURATION_ACTIONS = new Set(["excluded", "restored", "variables excluded", "variables restored", "summary", "split applied", "split left"]);
const MAX_REASON = 200;
/** Free text from a person or a file: one line, no control characters, at most 200 characters. */
export const cleanReason = (text) =>
  typeof text === "string" ? text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite);
export const sameRange = (a, b) => Math.min(...a) === Math.min(...b) && Math.max(...a) === Math.max(...b);

/** A curation log entry as stored, or null when it is malformed. */
export function cleanCurationEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const at = cleanTime(entry.at);
  const action = typeof entry.action === "string" && CURATION_ACTIONS.has(entry.action) ? entry.action : null;
  if (!at || !action) return null;
  const clean = { at, action, reason: cleanReason(entry.reason), testSeen: entry.testSeen === true };
  if (action === "summary") {
    // What was excluded when earlier entries (those it covers: own entries up
    // to `covers.seq`) were summarised; they are kept in full in a saved file.
    const excluded = Array.isArray(entry.excluded) ? entry.excluded : null;
    const covers = entry.covers;
    if (!excluded || !Number.isSafeInteger(covers?.seq) || !Number.isSafeInteger(covers?.count) || covers.count < 0) return null;
    clean.excluded = [];
    for (const e of excluded) {
      if (typeof e?.id !== "string" || !e.id || e.id.length > MAX_ID || clean.excluded.some((x) => x.id === e.id)) return null;
      clean.excluded.push({ id: e.id, reason: cleanReason(e.reason), at: cleanTime(e.at) });
    }
    clean.ranges = cleanRanges(entry.ranges);
    clean.covers = { seq: covers.seq, count: covers.count };
  } else if (action.startsWith("split")) {
    // The split itself (method, options, test ids), and for "split left" what replaced it.
    const split = cleanSplit(entry.split);
    if (!split) return null;
    clean.split = split;
    if (typeof entry.to === "string" && entry.to) clean.to = cleanReason(entry.to);
    // How many distinct splits of the file this browser had previewed when it applied this one.
    if (Number.isSafeInteger(entry.previewed) && entry.previewed >= 0) clean.previewed = entry.previewed;
    // Chosen (or left) after an earlier split of the file, without test results seen: their results may have been seen.
    if (entry.chosenAgain === true) clean.chosenAgain = true;
  } else if (action.startsWith("variables")) {
    if (!isRange(entry.range)) return null;
    clean.range = [Math.min(...entry.range), Math.max(...entry.range)];
  } else {
    if (typeof entry.id !== "string" || !entry.id || entry.id.length > MAX_ID) return null;
    clean.id = entry.id;
  }
  // `file`: this browser made the change by opening that saved analysis.
  if (typeof entry.file === "string" && entry.file) clean.file = cleanReason(entry.file);
  return withProvenance(clean, entry);
}

/** This browser's curation logs (storage, other tabs, memory) merged; duplicates once, oldest first. */
export const mergeCurationLogs = (...logs) => mergeHeld(logs, cleanCurationEntry);

/**
 * The calibration ids and variable ranges excluded now: a replay of this
 * browser's own decisions in the log, in time order. Entries copied from a
 * saved analysis's log are history from elsewhere and change nothing; the
 * changes that opening a file made here are logged as this browser's own.
 */
export function replayCuration(log, ids = study.cal.ids) {
  const samples = new Map();
  let ranges = [];
  const own = log.filter(isOwn);
  // From the latest summary of this browser's own entries, if there is one.
  const summary = own.findLastIndex((entry) => entry.action === "summary");
  if (summary >= 0) {
    for (const e of own[summary].excluded) samples.set(e.id, { ...e });
    ranges = own[summary].ranges.map((r) => r.slice());
  }
  for (const entry of own.slice(summary + 1)) {
    if (entry.action === "excluded") samples.set(entry.id, { id: entry.id, reason: entry.reason, at: entry.at });
    else if (entry.action === "restored") samples.delete(entry.id);
    else if (entry.action === "variables excluded" && !ranges.some((r) => sameRange(r, entry.range))) ranges.push(entry.range.slice());
    else if (entry.action === "variables restored") ranges = ranges.filter((r) => !sameRange(r, entry.range));
  }
  // In calibration order for the study on screen; as decided for another one.
  if (!ids) return { excluded: [...samples.values()], excludedRanges: ranges };
  return { excluded: ids.filter((id) => samples.has(id)).map((id) => samples.get(id)), excludedRanges: ranges };
}

export const cleanRanges = (list) => (Array.isArray(list) ? list.filter(isRange).map((r) => [Math.min(...r), Math.max(...r)]).slice(0, 100) : []);

/** This browser's own blind-mode entries (copied ones never count). */
export const ownExposures = (log = state.exposures) => log.filter(isOwn);
/** Those that say that test results were seen, or may have been. */
export const seenExposures = (log = state.exposures) => ownExposures(log).filter((entry) => entry.how !== HIDDEN_HOW);

// The entries that say that test results of their model were on screen. (A script run while blind may have read some; it showed none.)
export const SHOWN_HOW = new Set(["locked", "seen after locking", "seen without locking", "blind mode switched off", "shown by opening a saved analysis"]);

/** SHA-256 in hex: the browser's, or this small one where it is missing (plain http). */
export async function sha256Hex(bytes) {
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return hexOf(sha256Sync(bytes));
  }
}

export const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** SHA-256 of bytes, synchronously (where WebCrypto is missing, and for the log MACs, which must be synchronous). */
export function sha256Sync(bytes) {
  const K = Uint32Array.from([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = bytes.length;
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, (length * 8) >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(offset + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let t = 0; t < 64; t++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, k].forEach((value, i) => (h[i] = (h[i] + value) >>> 0));
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(i * 4, x));
  return out;
}

export const SPLIT_NAMES = { "kennard-stone": "Kennard–Stone", duplex: "DUPLEX" };
const SPLIT_SPACES = ["file", "model", "scores"];
export const SPLIT_SEEN = "split changed after test results were seen";
const SPLIT_MAX_IDS = 100000;
/** The first 16 hex digits of the SHA-256 of the test ids (in the file's order). */
export const splitDigest = (testIds) => hexOf(sha256Sync(new TextEncoder().encode(JSON.stringify(testIds)))).slice(0, 16);
export const splitKeyOf = (baseKey, testIds) => `${baseKey}~split-${splitDigest(testIds)}`;
export const isSplitKey = (key) => /~split-[0-9a-f]{16}$/.test(key);
export const baseKeyOf = (key) => key.replace(/~split-[0-9a-f]{16}$/, "");
/** The key of the file itself: without the columns chosen for it (`~read-…`, a study of its own) and without a split. (monitor.js, blindStudies, has the same.) */
export const fileKeyOf = (key) => baseKeyOf(key).replace(/~read-[0-9a-f]{16}$/, "");

/**
 * A split as logged and saved, its fields in a fixed order (they are
 * signed), or null when malformed: method, space ("file": the spectra as in
 * the file; "model": as the model saw them, window and preprocessing;
 * "scores": their PCA scores), count (rows selected for calibration), the
 * test ids (in the file's order), the rows that were not candidates (the
 * excluded ones), scale, and for "model" and "scores" the preprocessing,
 * window and kept variable ranges; for "scores" components and solver.
 */
export function cleanSplit(split) {
  if (!split || typeof split !== "object") return null;
  const ids = (list) =>
    Array.isArray(list) && list.length <= SPLIT_MAX_IDS && list.every((id) => typeof id === "string" && id && id.length <= MAX_ID) && new Set(list).size === list.length ? list.slice() : null;
  const testIds = ids(split.testIds);
  const notCandidates = ids(split.notCandidates ?? []);
  if (!testIds?.length || !notCandidates || !Object.hasOwn(SPLIT_NAMES, split.method) || !SPLIT_SPACES.includes(split.space)) return null;
  if (!Number.isSafeInteger(split.count) || split.count < 1 || notCandidates.some((id) => testIds.includes(id))) return null;
  const out = { method: split.method, space: split.space, count: split.count, testIds, notCandidates, scale: split.scale === true };
  if (split.space !== "file") {
    if (!isPreprocessToken(split.preprocess) || !Number.isFinite(split.from) || !Number.isFinite(split.to)) return null;
    if (split.ranges !== null && split.ranges !== undefined && !(Array.isArray(split.ranges) && split.ranges.every(isRange))) return null;
    Object.assign(out, { preprocess: canonicalPreprocess(split.preprocess), from: split.from, to: split.to, ranges: split.ranges ? cleanRanges(split.ranges) : null });
  }
  if (split.space === "scores") {
    if (!Number.isInteger(split.components) || split.components < 1 || split.components > 50 || !["auto", "full"].includes(split.solver)) return null;
    Object.assign(out, { components: split.components, solver: split.solver });
  }
  return out;
}

/** A blind-mode key of the Calibration transfer card: the model's key, then "|transfer:" and a digest of the transfer. */
export function isTransferKey(key) {
  return typeof key === "string" && key.includes("|transfer:");
}

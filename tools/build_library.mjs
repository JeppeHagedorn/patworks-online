#!/usr/bin/env node
// Build the Library's two files from docs/library/*.md, the engine and
// docs/PORTING.md:
//   library-list.json  every method, one line each: what the list and the
//                      search need, and what PATworks has and this page not
//   library-data.json  the rest of each entry: advice, options, example
//
//   node tools/build_library.mjs
//
// A person writes titles, advice, what an option does, and examples
// (docs/library/README.md says how). Names, defaults, choices, status and the
// level of the evidence are never typed: they come from the engine
// (tools/library_engine.mjs), PORTING.md and the stored results. A field or a
// default that is typed all the same is refused, as is every entry that does
// not fit the engine; then nothing is written. tools/check_library.mjs builds
// again, compares, and runs the examples.
//
// library-list.json: { version, e: [{ n, j, s, at, need, t, p, q, here }], rest: [{ n, s, m, r }] }
//   n name (in PATworks, or `here`: of this port only), j name in a script,
//   s stage, at place on the page, need what the study must have, t title,
//   p purpose, q search words; rest: a row of PORTING.md that is not
//   available, its status, section and, where the row gives one, reason.
// library-data.json: { version, e: { n: { st, miss, todo, w, x, see, ev, by, m, sec, o, c } } }
//   st status, miss what is missing, todo the advice is not written yet, w use
//   it when, x not when, see compare with, ev levels of the evidence, by what
//   the property checks show, m the models on screen its example takes (a
//   route of web/contract.js, or a list of ops), sec seconds its example takes
//   on a large study, where that is long, o options, c the example.
//   o: [{ n, h, u, s, d, req, c, k, low, only }]: name, help, unit, start with;
//   d default (null: none; { from, to, count } for a long list; absent: not
//   known), req it must be given, c choices, k "flag" or "whole", low [lowest
//   value, whether that itself is refused], only [option, value] without which
//   it has no effect.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { MODELS, ROUTES } from "../web/contract.js";
import { CALLS, NO_OPTIONS, exampleOptions, factoryOptions, loadEngine, setting, synthetic } from "./library_engine.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");

/** Where the built files are. They move to web/ (and into its offline list) with the page's drawer, which is the first to load them. */
export const BUILT = { list: "docs/library/library-list.json", data: "docs/library/library-data.json" };
export const MISSING = "tools/fixtures/library_missing.json";
/** The files of docs/library/, in the order of the list. */
export const FAMILIES = ["data", "diagnostics", "model-selection", "preprocessing", "compose", "selection", "regression", "classification", "validation", "monitoring", "studies"];
export const STAGES = ["data", "explore", "splits", "preprocess", "select", "model", "compare", "validate", "predict", "studies"];
/** The words of `Needs`. The page looks for the first kind in the study; an example makes the last kind itself. */
export const NEEDS = {
  study: ["response", "classes", "batches", "new spectra", "no negative values"],
  always: ["nothing", "order of time"],
  made: ["files", "own function", "plan", "blocks", "pure spectra", "second instrument", "temperatures", "repeats", "external spectra"],
};
/** Entries for what only this port has: no row of PORTING.md. */
export const ONLY_HERE = ["recipe", "openRecipe", "fitSteps", "fromCSV", "withReferences", "withClasses", "stack"];
const FIELDS = ["Title", "Stage", "Purpose", "Use it when", "Not when", "Also called", "Needs", "On the page", "Script name", "Model", "Compare with", "Evidence", "Time"];
const REQUIRED = ["Title", "Stage", "Purpose", "Also called", "Needs"];
/** Fields of a written entry: with one of them it is no longer "not written yet". */
const WRITTEN = ["Use it when", "Not when"];

// ------------------------------------------------------------------ sources

/** The sources: { name of the file without .md: its text }, options.md among them. */
export function readSources() {
  return Object.fromEntries(readdirSync(`${root}docs/library`).filter((name) => name.endsWith(".md") && name !== "README.md").sort().map((name) => [name.slice(0, -3), read(`docs/library/${name}`)]));
}

const HEADS = [
  ["Option", "What it does", "Unit", "Start with"],
  ["Option", "What it does", "Unit", "Default", "Start with"],
];
/** The rows of an option table; what is wrong goes to `wrong`. */
function parseTable(lines, wrong) {
  const cells = (line) => line.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
  const head = HEADS.find((h) => JSON.stringify(h) === JSON.stringify(cells(lines[0])));
  if (!head) return wrong(`the option table must begin with | ${HEADS.map((h) => h.join(" | ")).join(" | or | ")} |`), [];
  if (!/^\|(?: ---+ \|)+$/.test(lines[1] ?? "") || cells(lines[1]).length !== head.length) wrong("the second line of the option table must be | --- | --- | ...");
  return lines.slice(2).flatMap((line) => {
    const row = cells(line);
    const [, name, , partner, value] = /^(\w+)( \(only with (\w+): ([^)]+)\))?$/.exec(row[0]) ?? [];
    if (row.length !== head.length || !name) return wrong(`this line of the option table cannot be read: ${line}`), [];
    if (!row[1]) wrong(`${name}: "What it does" is empty`);
    const [help, unit] = row.slice(1);
    return [{ name, help, unit, written: head.length === 5 ? row[3] : "", start: row.at(-1), only: partner ? [partner, literal(value)] : null }];
  });
}

/** A value as the sources write it: JSON, "none" for nothing, a sum such as 10 / 3.3. Undefined when it is none of these. */
export function literal(text) {
  if (text === "none") return null;
  if (/^[-\d.e+*/() ]+$/i.test(text) && /\d/.test(text)) {
    try {
      return Function(`"use strict"; return (${text});`)();
    } catch {
      return undefined;
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One source file as entries: { name, file, fields, table (or null), expect, code }. Every line must be understood. */
function parseFile(file, text, faults) {
  return text.split(/^## /m).slice(1).map((block) => {
    const lines = block.split("\n");
    const entry = { name: lines[0].trim(), file, fields: {}, table: null, expect: [], code: null };
    const wrong = (what) => void faults.push(`${file}.md, ${entry.name}: ${what}`);
    for (let k = 1; k < lines.length; k++) {
      const line = lines[k];
      if (!line.trim()) continue;
      const field = /^- ([^:]+): (.*)$/.exec(line);
      const expect = /^<!-- expect: (.*) -->$/.exec(line);
      if (field) {
        const [, name, value] = field;
        if (!FIELDS.includes(name)) wrong(`"${name}" is no field to write (${FIELDS.join(", ")}); names, defaults, choices, status and the level of the evidence are filled in by the build`);
        else if (name in entry.fields) wrong(`"${name}" stands twice`);
        else if (!value.trim()) wrong(`"${name}" is empty`);
        else entry.fields[name] = value.trim();
      } else if (expect) {
        try {
          entry.expect.push(new RegExp(expect[1]));
        } catch (error) {
          wrong(`the expected output is no regular expression: ${error.message}`);
        }
      } else if (line.startsWith("|")) {
        const from = k;
        while (lines[k + 1]?.startsWith("|")) k++;
        if (entry.table) wrong("a second option table");
        entry.table = parseTable(lines.slice(from, k + 1), wrong);
      } else if (line === "```js") {
        const end = lines.indexOf("```", k);
        if (end < 0) {
          wrong("the example has no end (```)");
          break;
        }
        if (entry.code !== null) wrong("a second example");
        entry.code = `${lines.slice(k + 1, end).join("\n")}\n`;
        k = end;
      } else wrong(`this line belongs to nothing: ${line.slice(0, 80)}`);
    }
    return entry;
  });
}

/** options.md: the text of options that mean the same everywhere. */
function parseShared(text, faults) {
  const lines = text.split("\n").filter((line) => line.startsWith("|"));
  const rows = lines.length ? parseTable(lines, (what) => faults.push(`options.md: ${what}`)) : [];
  return new Map(rows.map((row) => [row.name, row]));
}

// ------------------------------------------------------------------ PORTING

/** The rows of PORTING.md: { names, section, status, note, available }. */
export function portingRows(text = read("docs/PORTING.md")) {
  const rows = [];
  let section = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) section = line.slice(3).trim().replace(/^patworks\.?/, "");
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length !== 7 || !/^`[^`]+`$/.test(cells[1])) continue;
    const title = cells[1].slice(1, -1);
    const names = title.split(/ [/+] /).map((name) => name.replace(/\s*\(.*/, "").trim());
    rows.push({ title, names, section, status: cells[2], note: cells[5], available: /^(?:partly )?ported$/.test(cells[2]) });
  }
  return rows;
}

/** The rows an entry is about: its name is one of theirs, or, where two sections have it, "KNN regression". */
export function rowsOf(name, rows) {
  if (ONLY_HERE.includes(name)) return [];
  return name.split("+").flatMap((part) => {
    const [own, section] = part.split(" ");
    return rows.filter((row) => row.names.includes(own) && (!section || row.section === section));
  });
}

// ----------------------------------------------------------------- evidence

const FIXTURES = "crates/patworks-core/tests/fixtures/";
/** Results stored by PATworks itself; the other files hold independent calculations. */
const FROM_PATWORKS = /_patworks\.json$|^patworks_|^upstream_|^pls2_patworks_reference\.json$/;
const parsedFixtures = new Map();
function fixture(name) {
  // (Python writes NaN and Infinity, which are no JSON)
  if (!parsedFixtures.has(name)) parsedFixtures.set(name, JSON.parse(read(FIXTURES + name).replace(/(?<=[\s[:,])(?:NaN|-?Infinity)(?=\s*[,\]}])/g, "null")));
  return parsedFixtures.get(name);
}

/**
 * What a pointer shows: { level: "patworks" or "independent" } for a stored
 * result ("mixture_reference.json#mcr", "...#cases[its name]"), { level:
 * "properties", says } for a line of a check script and what it shows
 * ("check_doe.mjs[text in the script] what it shows"). Throws when nothing
 * is there.
 */
function evidence(pointer) {
  const property = /^(check_\w+\.mjs)\[(.+?)\] (.+)$/.exec(pointer);
  if (property) {
    const [, file, text, says] = property;
    if (!existsSync(`${root}tools/${file}`)) throw new Error(`there is no tools/${file}`);
    if (!read(`tools/${file}`).includes(text)) throw new Error(`tools/${file} does not hold "${text}"`);
    return { level: "properties", says };
  }
  const [file, path] = pointer.split("#");
  if (!/^\w+\.json$/.test(file) || !path || !/^\w+(?:\.\w+|\[[^\]]+\])*$/.test(path)) throw new Error('write it as "file.json#key.key[name]"');
  if (!existsSync(`${root}${FIXTURES}${file}`)) throw new Error(`there is no ${FIXTURES}${file}`);
  let value = fixture(file);
  for (const [, key, item] of path.matchAll(/(\w+)|\[([^\]]+)\]/g)) {
    if (key === "skipped") throw new Error("it leads into what the check leaves out");
    value = key !== undefined ? value?.[key] : Array.isArray(value) ? value.find((x) => x?.name === item) : undefined;
    if (value === undefined || value === null) throw new Error(`nothing is stored there (${key ?? `[${item}]`})`);
  }
  if (typeof value === "object" && !Object.keys(value).length) throw new Error("what is stored there is empty");
  if (value.skipped === true || typeof value.skipped === "string") throw new Error("the check leaves this case out");
  return { level: FROM_PATWORKS.test(file) ? "patworks" : "independent" };
}

// ------------------------------------------------------------------ the build

/** What the build knows beside the sources: the engine, PORTING.md, the pages. */
export async function context() {
  const pw = await loadEngine();
  const byBatch = synthetic(pw, { batches: 4, test: 6 });
  const byClass = synthetic(pw, { rows: 30, classes: 3, test: 6 });
  const onBatches = setting(pw, byBatch);
  const fitted = await onBatches.template.fit(onBatches.cal);
  const methods = [];
  for (let type = Object.getPrototypeOf(fitted); type && type !== Object.prototype; type = Object.getPrototypeOf(type)) methods.push(...Object.getOwnPropertyNames(type));
  const names = Object.entries(pw).flatMap(([name, value]) => (value && typeof value === "object" ? Object.keys(value).map((key) => `${name}.${key}`) : [name]));
  return {
    pw,
    rows: portingRows(),
    names: [...names, ...new Set(methods.filter((name) => name !== "constructor").map((name) => `FittedPipeline.${name}`))],
    pages: Object.fromEntries(["index.html", "monitor.html"].map((page) => [page, read(`web/${page}`)])),
    small: { classes: setting(pw, byClass), other: onBatches },
    facts: new Map(),
  };
}

/** The name in a script that follows from the name in PATworks: the same letters in another case; a function rather than a class. */
function derivedName(name, names) {
  for (const own of name.split("+").map((part) => part.split(" ")[0].toLowerCase())) {
    const same = names.filter((known) => known.toLowerCase() === own).sort((a, b) => /^[A-Z]/.test(a) - /^[A-Z]/.test(b));
    const inside = names.filter((known) => known.toLowerCase().endsWith(`.${own}`));
    if (same.length || inside.length) return same[0] ?? inside[0];
  }
  return null;
}

/** The options of an entry's function as the engine gives them, or null where nothing lists them yet; kept, because they do not depend on the text. */
async function factsOf(entry, ctx) {
  const code = entry.code ?? CALLS[entry.js];
  const key = `${entry.js}\n${code}`;
  if (!ctx.facts.has(key)) {
    const made = factoryOptions(ctx.pw, entry.js);
    const given = /\bclasses\b/.test(entry.fields.Needs ?? "") ? ctx.small.classes : ctx.small.other;
    ctx.facts.set(key, made ?? (entry.js in NO_OPTIONS ? [] : code ? await exampleOptions(ctx.pw, code, given, entry.js) : null));
  }
  return ctx.facts.get(key);
}

/** The models on screen an example that uses `template` takes: a route of the contract, or ops. */
function modelsOf(entry, wrong) {
  const uses = /\btemplate\b/.test(entry.code ?? "");
  const written = entry.fields.Model;
  if (!uses) {
    if (written) wrong('"Model" is for an example that uses `template`');
    return undefined;
  }
  const own = Object.hasOwn(ROUTES, entry.js) ? entry.js : undefined;
  if (!written) {
    if (!own) wrong('the example uses `template`: say in "Model" which models it takes (a route of web/contract.js, or pls, pcr, ...)');
    return own;
  }
  if (written === own) wrong(`"Model: ${written}" follows from the name; leave it out`);
  if (Object.hasOwn(ROUTES, written)) return written;
  return written.split(", ").map((name) => {
    const op = name === "pls" ? "pls1" : Object.keys(MODELS).find((known) => known.toLowerCase() === name.toLowerCase());
    if (!op) wrong(`"Model": ${name} is no model and no route of web/contract.js`);
    return op;
  });
}

/** The name of a work package of this port ("package A10", with the wave it was made in), which tells a user nothing. */
const PACKAGE = "(?:wave \\d+, )?package [A-Z]\\d+(?:, wave \\d+)?";
/** A note of PORTING.md for the page: without code marks and the names of work packages. */
const inWords = (note) =>
  note
    .replace(/`/g, "")
    .replace(new RegExp(`\\s*\\(${PACKAGE}\\)`, "g"), "")
    .replace(new RegExp(`[,;] ${PACKAGE}(?=[).,;]|$)`, "g"), "")
    .replace(new RegExp(`^${PACKAGE}(?:[.,;:]\\s*|$)`), "");
const LONG = 10;
const shortened = (value) => (Array.isArray(value) && value.length > LONG ? { from: value[0], to: value.at(-1), count: value.length } : value);
/** Drop what is not there, so that the files hold no empty field. */
const lean = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== "" && value !== false));

/** The options of an entry: what the engine says and what a person wrote, which must be about the same names. */
async function optionsOf(entry, shared, ctx, wrong) {
  let facts;
  try {
    facts = await factsOf(entry, ctx);
  } catch (error) {
    wrong(error.message);
    return undefined;
  }
  if (!facts) {
    if (entry.written) wrong(`nothing lists the options of pw.${entry.js}(): write an example that calls it, or a call in CALLS (tools/library_engine.mjs)`);
    return undefined;
  }
  const byName = new Map(facts.map((fact) => [fact.name, fact]));
  const own = new Map((entry.table ?? []).map((row) => [row.name, row]));
  if ((entry.table ?? []).length !== own.size) wrong("an option stands twice in the table");
  for (const name of own.keys()) if (!byName.has(name)) wrong(`"${name}" is not an option of pw.${entry.js}() (${[...byName.keys()].join(", ") || "it takes none"})`);
  // A table is complete, with the texts of options.md for what it leaves out; only an entry with a control on the page may have none.
  const described = entry.written && (entry.table !== null || !entry.fields["On the page"]);
  const order = [...own.keys()].filter((name) => byName.has(name)).concat([...byName.keys()].filter((name) => !own.has(name)));
  const options = order.map((name) => {
    const fact = byName.get(name);
    const text = own.get(name) ?? (described ? shared.get(name) : undefined);
    if (described && !text) wrong(`the option "${name}" is not described`);
    const known = "default" in fact || fact.needed;
    let value = fact.default;
    let needed = fact.needed;
    if (own.get(name)?.written && known) wrong(`${name}: its default is the engine's to say (${fact.needed ? "it must be given" : JSON.stringify(fact.default)}); leave the cell empty`);
    else if (described && !known) {
      if (!text?.written) wrong(`${name}: the engine does not print its default; write it under "Default" (none for no value, "must be given" where it is refused without)`);
      else if (text.written === "must be given") needed = true;
      else if ((value = literal(text.written)) === undefined) wrong(`${name}: the default ${text.written} cannot be read; write 0.05, 10 / 3.3, "auto", true, [1, 2] or none`);
    }
    if (text?.only && (!byName.has(text.only[0]) || text.only[1] === undefined)) wrong(`${name}: "only with" must name another option and its value`);
    return {
      ...lean({ n: name, h: text?.help, u: text?.unit, s: text?.start, c: fact.choices, k: fact.type, low: fact.low, req: needed, only: text?.only }),
      ...(value === undefined || needed ? {} : { d: shortened(value) }),
    };
  });
  return options;
}

/** One entry of the sources, checked against everything the build knows: { list, data } and its faults. */
async function buildEntry(entry, { shared, all, ctx }, faults) {
  const wrong = (what) => void faults.push(`${entry.file}.md, ${entry.name}: ${what}`);
  const { fields } = entry;
  for (const field of REQUIRED) if (!(field in fields)) wrong(`"${field}" is missing`);
  if (fields.Stage && !STAGES.includes(fields.Stage)) wrong(`there is no stage "${fields.Stage}" (${STAGES.join(", ")})`);
  const needs = (fields.Needs ?? "").split(", ").filter(Boolean);
  for (const need of needs) if (!Object.values(NEEDS).flat().includes(need)) wrong(`"${need}" is no word of "Needs" (${Object.values(NEEDS).flat().join(", ")})`);
  if (needs.includes("nothing") && needs.length > 1) wrong('"Needs: nothing" stands alone');

  const place = fields["On the page"];
  if (place) {
    const [page, id] = place.includes("#") ? place.split("#") : ["index.html", place];
    if (!ctx.pages[page]?.includes(`id="${id}"`)) wrong(`the page has no element "${place}"`);
  }
  const derived = derivedName(entry.name, ctx.names);
  entry.js = fields["Script name"] ?? derived;
  // (what only the page does, such as leaving samples out with a reason)
  if (entry.js === "none") {
    entry.js = null;
    if (!place) wrong('"Script name: none" is for what the page does itself: say where in "On the page"');
  } else if (!entry.js) wrong('no function of web/patworks.js has this name; say which one it is in "Script name"');
  else if (!ctx.names.includes(entry.js)) wrong(`web/patworks.js has no ${entry.js}`);
  else if (fields["Script name"] === derived) wrong(`"Script name: ${derived}" follows from the name; leave it out`);

  const rows = rowsOf(entry.name, ctx.rows);
  if (!ONLY_HERE.includes(entry.name) && !rows.some((row) => row.available)) wrong(rows.length ? `docs/PORTING.md says ${rows[0].status}` : "docs/PORTING.md has no such row");

  // Not written yet: no advice, no table and no example, and tools/fixtures/library_missing.json names it.
  entry.written = WRITTEN.some((field) => field in fields) || entry.table !== null || entry.code !== null;
  if (entry.written) {
    for (const field of WRITTEN) if (!(field in fields)) wrong(`"${field}" is missing`);
    if (!place && entry.code === null) wrong("it has no control on the page, so it needs an example");
    if (entry.code !== null && !entry.expect.length) wrong("the example has no <!-- expect: ... --> line");
  } else for (const field of ["Compare with", "Evidence", "Model", "Time"]) if (field in fields) wrong(`"${field}" belongs to a written entry ("Use it when" is missing)`);
  const see = (fields["Compare with"] ?? "").split(", ").filter(Boolean);
  for (const other of see) if (!all.has(other) || other === entry.name) wrong(`"Compare with": there is no entry ${other}`);
  const shown = (fields.Evidence ?? "").split("; ").filter(Boolean).flatMap((pointer) => {
    try {
      return [evidence(pointer)];
    } catch (error) {
      return wrong(`"Evidence" ${pointer}: ${error.message}`), [];
    }
  });
  const seconds = /^(\d+) s$/.exec(fields.Time ?? "")?.[1];
  if (fields.Time && (!seconds || entry.code === null)) wrong('"Time" is what the example takes on a large study, as check_library.mjs --time prints it: "25 s"');
  const models = modelsOf(entry, wrong);
  const options = ctx.names.includes(entry.js) ? await optionsOf(entry, shared, ctx, wrong) : undefined;

  const partly = rows.find((row) => row.status === "partly ported");
  const missing = partly && /\bmissing: (.+)$/i.exec(partly.note)?.[1];
  const listOrNot = (list) => (list.length ? list : undefined);
  return {
    list: lean({ n: entry.name, j: entry.js, s: fields.Stage, at: place, need: fields.Needs, t: fields.Title, p: fields.Purpose, q: fields["Also called"], here: ONLY_HERE.includes(entry.name) }),
    data: lean({
      st: rows.length ? (partly ? "partly ported" : "ported") : undefined,
      miss: missing && inWords(missing),
      todo: !entry.written,
      w: fields["Use it when"],
      x: fields["Not when"],
      see: listOrNot(see),
      ev: listOrNot([...new Set(shown.map(({ level }) => level))]),
      by: listOrNot(shown.filter(({ says }) => says).map(({ says }) => says)),
      m: models,
      sec: seconds && Number(seconds),
      o: options,
      c: entry.code,
    }),
  };
}

/**
 * The two files built from the sources, as texts, with the entries and every
 * fault found: { list, data, entries, faults }. With `only` (names), the
 * other entries are read but not asked of the engine: for a quick look at one.
 */
export async function build(sources, ctx, { only = null } = {}) {
  const faults = [];
  for (const file of Object.keys(sources)) if (file !== "options" && !FAMILIES.includes(file)) faults.push(`${file}.md: no family of the Library (${FAMILIES.join(", ")})`);
  const shared = parseShared(sources.options ?? "", faults);
  const entries = FAMILIES.flatMap((file) => (sources[file] === undefined ? [] : parseFile(file, sources[file], faults)));
  const all = new Set(entries.map(({ name }) => name));
  if (all.size !== entries.length) faults.push(`two entries are called ${entries.map(({ name }) => name).filter((name, k, names) => names.indexOf(name) !== k).join(", ")}`);
  const built = [];
  for (const entry of entries) if (!only || only.includes(entry.name)) built.push([entry.name, await buildEntry(entry, { shared, all, ctx }, faults)]);

  // Every method that is here has one entry.
  const covered = new Map();
  for (const { name } of entries) for (const row of new Set(rowsOf(name, ctx.rows))) covered.set(row, [...(covered.get(row) ?? []), name]);
  for (const row of ctx.rows) {
    const by = covered.get(row) ?? [];
    if (row.available && by.length !== 1) faults.push(`docs/PORTING.md, ${[row.section, row.title].filter(Boolean).join(".")}: ${by.length ? `${by.length} entries (${by.join(", ")})` : "no entry in docs/library"}`);
  }
  for (const name of ONLY_HERE) if (!all.has(name)) faults.push(`${name}: no entry in docs/library`);

  const rest = ctx.rows.filter((row) => !row.available).map((row) => ({ n: row.title, s: row.status, m: row.section, r: inWords(row.note) || undefined }));
  const named = /\bpackages? [A-Z]\d+/;
  for (const { n, r = "" } of [...rest, ...built.map(([n, { data }]) => ({ n, r: data.miss }))]) if (named.test(r)) faults.push(`docs/PORTING.md, ${n}: "${named.exec(r)[0]}" would reach the page: write it as "(package A10, wave 12)" or first in the note, and it is left out`);
  const lines = (items) => items.map((item) => JSON.stringify(item)).join(",\n");
  return {
    entries,
    faults,
    list: `{"version":1,"e":[\n${lines(built.map(([, { list }]) => list))}\n],"rest":[\n${lines(rest)}\n]}\n`,
    data: `{"version":1,"e":{\n${built.map(([name, { data }]) => `${JSON.stringify(name)}:${JSON.stringify(data)}`).join(",\n")}\n}}\n`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { list, data, entries, faults } = await build(readSources(), await context());
  if (faults.length) {
    console.error(`${faults.join("\n")}\n${faults.length} fault(s); nothing was written.`);
    process.exit(1);
  }
  const written = entries.filter((entry) => entry.written).length;
  const size = (text) => `${(text.length / 1024).toFixed(0)} kB, ${(gzipSync(text, { level: 9 }).length / 1024).toFixed(1)} kB gzip`;
  writeFileSync(`${root}${BUILT.list}`, list);
  writeFileSync(`${root}${BUILT.data}`, data);
  console.log(`${entries.length} entries, ${written} written: ${BUILT.list} (${size(list)}), ${BUILT.data} (${size(data)})`);
  process.exit(0);
}

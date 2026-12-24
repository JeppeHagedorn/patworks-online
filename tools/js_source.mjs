// JavaScript read as text by the checks: what of it is code, and what strings,
// templates, comments and regular expressions hold. Shared by check_long_data
// (which has the cases it must read rightly) and check_moved.

/** Words after which a slash begins a regular expression, and those whose brackets are followed by a statement. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "instanceof", "new", "throw", "do", "else", "await", "yield"]);
const HEADS = new Set(["if", "while", "for", "with"]);
const NAME = /^[\w$#\\\u0080-\uffff]/;
/**
 * JavaScript with what is not code as spaces of the same length: { code: without comments and what strings, templates
 * and regular expressions hold (what a template computes is code), text: without comments only, held: where the strings
 * and templates are ([from, to]), problem: why it could not be read, or "" }. A bracket counted in the wrong place would
 * hide a spread: what does not add up is a problem.
 */
export function codeOf(source) {
  const [code, text] = [source.split(""), source.split("")];
  const blank = (list, from, to) => {
    for (let k = from; k < to; k++) if (list[k] !== "\n") list[k] = " ";
  };
  const held = [];
  const open = []; // the brackets open here: { is, head: of an if, value: what it closes is a value, from: of the template }
  let last = ""; // the token before: a word, a sign, or "value" (a string, a template, a regular expression, what brackets closed)
  let word = ""; // the word before that, or "."
  let at = 0;
  const problem = (why, where = at) => ({ code: code.join(""), text: text.join(""), held, problem: `line ${source.slice(0, where).split("\n").length}: ${why}` });
  /** Is what comes now a value of its own (so that a slash begins a regular expression, and a brace an object)? */
  const begins = () => !NAME.test(last) || (BEFORE_REGEX.has(last) && word !== ".");
  const token = (is) => ([word, last] = [last, is]);
  /** The rest from `from` of the template that began at `began`: to its end, or to what it computes next. */
  const template = (from, began = from) => {
    let to = from;
    while (to < source.length && source[to] !== "`" && !source.startsWith("${", to)) to += source[to] === "\\" ? 2 : 1;
    blank(code, from, Math.min(to, source.length));
    if (source[to] === "`") {
      held.push([began, to]);
      token("value");
    } else {
      open.push({ is: "${", from: began });
      token("(");
      to++;
    }
    at = to + 1;
    return to < source.length;
  };
  while (at < source.length) {
    const c = source[at];
    const from = at;
    if (/\s/.test(c)) at++;
    else if (source.startsWith("//", at) || source.startsWith("/*", at)) {
      const end = source[at + 1] === "/" ? source.indexOf("\n", at) : source.indexOf("*/", at + 2) + 2;
      if (end === 1) return problem("a comment that does not end");
      at = end < 0 ? source.length : end;
      for (const list of [code, text]) blank(list, from, at);
    } else if (c === '"' || c === "'") {
      for (at++; at < source.length && source[at] !== c && source[at] !== "\n"; at++) if (source[at] === "\\") at++;
      if (source[at] !== c) return problem("a string that does not end", from);
      held.push([from + 1, at]);
      blank(code, from + 1, at++);
      token("value");
    } else if (c === "`") {
      if (!template(at + 1)) return problem("a template that does not end", from);
    } else if (c === "/" && begins()) {
      let set = false; // (a slash in square brackets does not end it)
      for (at++; at < source.length && source[at] !== "\n" && (set || source[at] !== "/"); at++) {
        if (source[at] === "\\") at++;
        else if (source[at] === "[") set = true;
        else if (source[at] === "]") set = false;
      }
      if (source[at] !== "/") return problem("a regular expression that does not end", from);
      blank(code, from + 1, at++);
      while (/[a-z]/.test(source[at] ?? "")) blank(code, at, ++at);
      token("value");
    } else if (NAME.test(c)) {
      while (at < source.length && (NAME.test(source[at]) || (/\d/.test(c) && source[at] === "." && source[at + 1] !== "."))) at++;
      token(source.slice(from, at));
    } else if ("([{".includes(c)) {
      open.push({ is: c, head: c === "(" && HEADS.has(last) && word !== ".", value: c !== "{" || (begins() && !["", ";", "{", "=>", "do", "else"].includes(last)) });
      token(c);
      at++;
    } else if (")]}".includes(c)) {
      const was = open.pop();
      if (was?.is === "${" && c === "}") {
        if (!template(at + 1, was.from)) return problem("a template that does not end", was.from);
      } else {
        if (was?.is !== { ")": "(", "]": "[", "}": "{" }[c]) return problem(`a ${c} that closes nothing`);
        // (After the brackets of an if, and after a block, a statement begins.)
        token(was.head || !was.value ? ";" : "value");
        at++;
      }
    } else {
      const sign = /^(?:\+\+|--|=>|\.\.\.|\?\.(?!\d))/.exec(source.slice(at, at + 4))?.[0] ?? c;
      at += sign.length;
      if (sign === "?.") token(".");
      else if (!((sign === "++" || sign === "--") && !begins())) token(sign); // (i++ is a value as i is)
    }
  }
  return { ...problem(""), problem: open.length ? `${open.length} brackets that are not closed` : "" };
}

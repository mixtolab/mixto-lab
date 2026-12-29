// The minimum needed to read a test's text without depending on a parser from the PR's tree (the
// gate runs from a copy of main, with no dependencies). K1 of ADR 0139.

/** After what a `/` opens a regular expression and is not a division. */
const BEFORE_AN_EXPRESSION =
  /(^|[(,=:[!&|?{};+\-*%<>~^]|\b(return|typeof|case|in|of|new|delete|void|await|yield|throw))\s*$/;

/**
 * The same text, with the same length and the same lines, with the content of strings, templates,
 * regular expressions and comments masked: this way a parenthesis or an `expect(` written inside a
 * string does not count. A quote or a `/` that does not close on its line opens nothing (the
 * apostrophe of a JSX text). An unclosed block comment or template is an error: that file could not
 * be read.
 */
export function mask(text) {
  const output = text.split("");
  const masks = (from, until) => {
    for (let i = from; i < until; i += 1) if (output[i] !== "\n") output[i] = "_";
  };

  /** The index of the quote closing on the same line, or -1. */
  const closingOnTheLine = (from, closing) => {
    let inClass = false;
    for (let i = from; i < text.length && text[i] !== "\n"; i += 1) {
      if (text[i] === "\\") i += 1;
      else if (closing === "/" && text[i] === "[") inClass = true;
      else if (closing === "/" && text[i] === "]") inClass = false;
      else if (text[i] === closing && !inClass) return i;
    }
    return -1;
  };

  /** Walks code from `i`; inside `${…}` it returns when it reaches its closing brace. */
  const code = (i, inTemplate) => {
    let braces = 0;
    while (i < text.length) {
      const c = text[i];
      const pair = text.slice(i, i + 2);
      if (pair === "//") {
        const end = text.indexOf("\n", i);
        const until = end === -1 ? text.length : end;
        masks(i, until);
        i = until;
      } else if (pair === "/*") {
        const end = text.indexOf("*/", i + 2);
        if (end === -1) throw new Error(`an unclosed comment (line ${lineOf(text, i)})`);
        masks(i, end + 2);
        i = end + 2;
      } else if (c === '"' || c === "'") {
        const end = closingOnTheLine(i + 1, c);
        if (end === -1) i += 1;
        else {
          masks(i + 1, end);
          i = end + 1;
        }
      } else if (c === "/" && BEFORE_AN_EXPRESSION.test(text.slice(Math.max(0, i - 12), i))) {
        const end = closingOnTheLine(i + 1, "/");
        if (end === -1) i += 1;
        else {
          masks(i + 1, end);
          i = end + 1;
        }
      } else if (c === "`") {
        i = template(i);
      } else if (c === "{") {
        braces += 1;
        i += 1;
      } else if (c === "}") {
        if (inTemplate && braces === 0) return i;
        braces -= 1;
        i += 1;
      } else i += 1;
    }
    return i;
  };

  /** From the opening backtick; returns the index following the closing one. */
  const template = (opens) => {
    let i = opens + 1;
    while (i < text.length) {
      if (text[i] === "\\") {
        masks(i, Math.min(i + 2, text.length));
        i += 2;
      } else if (text[i] === "`") return i + 1;
      else if (text.startsWith("${", i)) i = code(i + 2, true) + 1;
      else {
        masks(i, i + 1);
        i += 1;
      }
    }
    throw new Error(`an unclosed template (line ${lineOf(text, opens)})`);
  };

  code(0, false);
  return output.join("");
}

export function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/**
 * The arguments of the call whose parenthesis is at `opens`, cut from the original text and without
 * spaces, and where it closes. `null` if it does not close: it could not be read.
 */
function args(text, masked, opens) {
  const list = [];
  let depth = 0;
  let from = opens + 1;
  const add = (until) => {
    // Without spaces only to compare: two strings differing in a space are not equal, so the masked
    // parts (the content of the strings) are compared as they are.
    let joined = "";
    for (let i = from; i < until; i += 1) {
      const isSpace = /\s/.test(text[i]) && masked[i] !== "_";
      const isComment = masked[i] === "_" && /^\s*$/.test(text[i]);
      if (!isSpace || isComment) joined += text[i];
    }
    if (joined !== "") list.push(joined);
  };
  for (let i = opens; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth === 0) {
        add(i);
        return { list, closes: i };
      }
    } else if (c === "," && depth === 1) {
      add(i);
      from = i + 1;
    }
  }
  return null;
}

const EXPECT = /(?<![\w$.])expect(?:\.soft)?\s*\(/g;
const COMPARES = /^\s*\.\s*(toBe|toEqual|toStrictEqual|toMatchObject)\s*\(/;
const ASSERT =
  /(?<![\w$.])assert(?:\.strict)?\.(equal|strictEqual|deepEqual|deepStrictEqual)\s*\(/g;

/**
 * The assertions of a file that compare a value with itself (`expect(a.b).toBe(a.b)`,
 * `assert.equal(x, x)`): the text of both sides is the same. Returns each one with the lines it
 * takes. A call that does not close is an error: that file could not be read.
 */
export function comparedWithItself(text) {
  const masked = mask(text);
  const found = [];
  const read = (opens) => {
    const readOnes = args(text, masked, opens);
    if (readOnes === null) {
      throw new Error(`an assertion that does not close (line ${lineOf(text, opens)})`);
    }
    return readOnes;
  };
  const note = (from, until) =>
    found.push({
      from: lineOf(text, from),
      until: lineOf(text, until),
      text: text
        .slice(from, until + 1)
        .replace(/\s+/g, " ")
        .slice(0, 200),
    });
  for (const m of masked.matchAll(EXPECT)) {
    const oneEntry = read(m.index + m[0].length - 1);
    const continues = COMPARES.exec(masked.slice(oneEntry.closes + 1));
    if (continues === null) continue;
    const other = read(oneEntry.closes + continues[0].length);
    const [measured] = oneEntry.list;
    const [expected] = other.list;
    // Also a conditional whose last branch is the expected value (`c ? x : a.b` against `a.b`):
    // through that branch it is compared with itself.
    const onOneBranch = measured?.includes("?") && measured.endsWith(`:${expected}`);
    if (measured !== undefined && (measured === expected || onOneBranch))
      note(m.index, other.closes);
  }
  for (const m of masked.matchAll(ASSERT)) {
    const { list, closes } = read(m.index + m[0].length - 1);
    if (list.length >= 2 && list[0] === list[1]) note(m.index, closes);
  }
  return found.sort((a, b) => a.from - b.from);
}

/**
 * The lines taken by the test that starts at `line` (the one vitest or node reports), counting from
 * 1. It relies on the shape the repo's format leaves: the test closes on a line with the same
 * indentation that ends in `;`. In an `it.each`, the line is that of the table's closing and the
 * span goes up to where the table starts. If the closing is not found, the span reaches the end of
 * the file: when in doubt, more is flagged.
 */
export function testSpan(lines, line) {
  const indentOf = (text) => /^[ \t]*/.exec(text)[0].length;
  let from = line;
  const first = lines[line - 1] ?? "";
  const indentation = indentOf(first);
  if (/^[ \t]*[\])`}]/.test(first)) {
    while (from > 1) {
      from -= 1;
      const text = lines[from - 1];
      if (indentOf(text) === indentation && /^[ \t]*[\w$]/.test(text)) break;
    }
  } else if (/\)\s*;\s*$/.test(first)) {
    return { from, until: line };
  }
  for (let n = line + 1; n <= lines.length; n += 1) {
    const text = lines[n - 1];
    if (indentOf(text) === indentation && /^[ \t]*[\])}].*;\s*$/.test(text)) {
      return { from, until: n };
    }
  }
  return { from, until: lines.length };
}

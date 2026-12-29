// What is not written into the file of a package that did not finish (ADR 0129).
//
// The file keeps database queries, command lines and the tail of an output: all three can carry
// values (a user's data, a key, a URL with a password). Everything that cleans them is here, without
// importing anything, so that the child that talks to the database loads it on its own.
// It fails closed: what cannot be cleaned safely is not written.

/** What the line of JSON left by the child that looks at the database starts with. */
export const DATABASE_PREFIX = "RASTRO-BASE ";

/** How much of a query or of a line is kept, already cleaned. */
export const QUERY_LIMIT = 300;
export const LINE_LIMIT = 400;

const IS_IDENTIFIER = /[A-Za-z0-9_$]/;
const IS_TAG = /[A-Za-z0-9_\u0080-￿]/;

/** Where a block comment reaches (nested, as in Postgres), or the end of the text. */
function blockEnd(text, from) {
  let nesting = 1;
  let i = from;
  while (i < text.length && nesting > 0) {
    if (text.startsWith("/*", i)) {
      nesting += 1;
      i += 2;
    } else if (text.startsWith("*/", i)) {
      nesting -= 1;
      i += 2;
    } else {
      i += 1;
    }
  }
  return i;
}

/** Where a single-quoted string reaches (with `''` and, if it is of type E, with `\`). */
function stringEnd(text, from, withBackslash) {
  let i = from;
  while (i < text.length) {
    if (withBackslash && text[i] === "\\") i += 2;
    else if (text[i] === "'") {
      if (text[i + 1] === "'") i += 2;
      else return i + 1;
    } else i += 1;
  }
  return text.length;
}

/** The tag of a dollar-quoted string starting at `from` (`$$`, `$tag$`), or null. */
function dollarTag(text, from) {
  let i = from + 1;
  if (IS_TAG.test(text[i] ?? "") && /[0-9]/.test(text[i])) return null; // `$1` is a parameter
  while (i < text.length && IS_TAG.test(text[i])) i += 1;
  return text[i] === "$" ? text.slice(from, i + 1) : null;
}

/**
 * Leaves the shape of a query and removes its values: strings (`'…'`, `E'…'`, `$$…$$`), numbers and
 * comments become `?`. What is left unclosed (the database cuts the query at 1024 characters) is
 * discarded to the end. If a stray quote remains even so, the query is not returned.
 */
export function cleanQuery(text) {
  const entry = String(text ?? "");
  let output = "";
  let i = 0;
  while (i < entry.length) {
    const c = entry[i];
    const previousPath = entry[i - 1] ?? "";
    if (entry.startsWith("--", i)) {
      const end = entry.indexOf("\n", i);
      i = end === -1 ? entry.length : end;
      output += " ";
    } else if (entry.startsWith("/*", i)) {
      i = blockEnd(entry, i + 2);
      output += " ";
    } else if (c === "'") {
      // An E right before it (`E'a\'b'`) makes the backslash escape; anything else does not.
      const withPrefix = /[eEbBxXnN]/.test(previousPath) && !IS_IDENTIFIER.test(entry[i - 2] ?? "");
      const withBackslash = withPrefix && /[eE]/.test(previousPath);
      i = stringEnd(entry, i + 1, withBackslash);
      // The prefix (`E'…'`, `B'…'`) is part of the value: it goes with it.
      output = `${withPrefix ? output.slice(0, -1) : output}?`;
    } else if (c === '"') {
      // A quoted identifier: it is kept, but walked through to the end so as not to mistake
      // a single quote inside it for a string.
      let end = i + 1;
      while (end < entry.length && entry[end] !== '"') end += 1;
      output += entry.slice(i, end + 1);
      i = end + 1;
    } else if (c === "$" && !IS_IDENTIFIER.test(previousPath)) {
      const tag = dollarTag(entry, i);
      if (tag === null) {
        output += c;
        i += 1;
      } else {
        const end = entry.indexOf(tag, i + tag.length);
        i = end === -1 ? entry.length : end + tag.length;
        output += "?";
      }
    } else if (/[0-9]/.test(c) && !IS_IDENTIFIER.test(previousPath)) {
      const number = /^(0[xX][0-9a-fA-F_]+|[0-9][0-9_]*(\.[0-9_]*)?([eE][+-]?[0-9]+)?)/.exec(
        entry.slice(i),
      );
      i += number?.[0].length ?? 1;
      output += "?";
    } else {
      output += c;
      i += 1;
    }
  }
  const cleaned = output.replace(/\s+/g, " ").trim();
  if (cleaned.includes("'") || /\$[A-Za-z_]*\$/.test(cleaned))
    return "(query that could not be cleaned)";
  return cleaned.length > QUERY_LIMIT ? `${cleaned.slice(0, QUERY_LIMIT)}…` : cleaned;
}

/** Names that sound like a secret: their values are not written. */
const SECRET_NAME =
  /pass|secret|token|key|clave|credential|auth|cookie|private|signature|session|dsn|url|uri/i;
/** A value: in double quotes, in single quotes or up to the next space. */
const VALUE = `("[^"]*"|'[^']*'|\\S+)`;
/**
 * A name that sounds like a secret followed by `=` or `:`. The name can come in quotes, also escaped
 * ones: that is how JSON writes it (`"password":"…"`), and JSON inside JSON (`\"password\":\"…\"`).
 */
const NAME_WITH_VALUE = new RegExp(
  `((?:--?)?(?:\\\\*["'])?[\\w.-]*(?:${SECRET_NAME.source})[\\w.-]*(?:\\\\*["'])?)(\\s*[=:]\\s*)`,
  "gi",
);

/**
 * Where the value starting at `from` reaches, after a secret's name and its separator.
 * It fails closed: what has no known end is struck out to the end of the line.
 *
 * - In quotes (also escaped ones): up to the closing quote; with no closing one, to the end.
 * - After `: ` (a header, `Name: value`): to the end. There the value has spaces
 *   (`Authorization: Token abc`, `Cookie: a=b; sid=abc`, a sentence), and striking out a single word
 *   leaves the rest in sight.
 * - Anything else (`NAME=value`, `file.ts:12:3`): up to the next space.
 */
function valueEnd(line, from, separatorAt) {
  const opens = /^(\\*)(["'])/.exec(line.slice(from));
  if (opens !== null) {
    if (opens[1] !== "") {
      // Escaped quotes: the same sequence closes (`\"…\"`).
      const closing = line.indexOf(opens[0], from + opens[0].length);
      return closing === -1 ? line.length : closing + opens[0].length;
    }
    let i = from + 1;
    while (i < line.length) {
      if (line[i] === "\\") i += 2;
      else if (line[i] === opens[2]) return i + 1;
      else i += 1;
    }
    return line.length;
  }
  if (/:\s+$/.test(separatorAt)) return line.length;
  let i = from;
  while (i < line.length && !/\s/.test(line[i])) i += 1;
  return i;
}

/** Strikes out the value that follows each secret name of the line. */
function maskNamedValues(line) {
  let output = "";
  let from = 0;
  NAME_WITH_VALUE.lastIndex = 0;
  for (;;) {
    const found = NAME_WITH_VALUE.exec(line);
    if (found === null) break;
    const start = found.index + found[0].length;
    const end = valueEnd(line, start, found[2]);
    output += `${line.slice(from, start)}***`;
    from = end;
    NAME_WITH_VALUE.lastIndex = end;
  }
  return output + line.slice(from);
}

/** Strikes out, wherever they appear as they are, the secret values that are known. */
export function redactValues(text, secrets = []) {
  let clean = String(text ?? "");
  for (const secretValue of secrets) clean = clean.split(secretValue).join("***");
  return clean;
}

/** Leaves a text on a single line: line breaks and control characters become a space. */
export function onOneLine(text) {
  return String(text ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");
}

/**
 * How much of a line is looked at in order to clean it. The rules below cost the square of the length
 * on a line without spaces (progress dots, a hexadecimal dump): with 99,000 characters that is
 * between 5 and 17 s with the gate's process stopped, with no deadline to cut it.
 */
export const LIMIT_BEFORE_CLEANING = 4000;

/**
 * Cuts a line that is too long before cleaning it. The last word is left halfway and cannot be
 * cleaned safely (the key of a URL without its `@`): it is discarded whole.
 */
function cutBeforeCleaning(line) {
  if (line.length <= LIMIT_BEFORE_CLEANING) return line;
  let end = LIMIT_BEFORE_CLEANING;
  while (end > 0 && !/\s/.test(line[end - 1])) end -= 1;
  return `${line.slice(0, end)}…`;
}

/**
 * The values of the environment variables whose name sounds like a secret or a connection, to strike
 * them out wherever they appear as they are (a test that prints its key, a command line that repeats
 * it). Very short ones are not struck out: they would be a stray letter and would cover half the
 * text. The password on its own from a URL is not either (the control's one is `postgres`, and it
 * would cover even a connector's name): a URL's password is struck out by its shape, in `cleanLine`.
 */
export function secretValues(env) {
  const values = new Set();
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== "string" || value.length < 6 || !SECRET_NAME.test(name)) continue;
    values.add(value);
  }
  // Longest first: striking out a key does not leave half of the URL that contains it.
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * Removes from a line (of a command line or of an output) what looks like a secret: the password of
 * a URL, the value following a name that sounds like a secret (`NAME=value`, `"name":"value"`,
 * `Name: value to the end`, `--name value`), a `Bearer`, and the secret values that are known. It
 * never lets it go past `LINE_LIMIT`.
 */
export function cleanLine(text, secrets = []) {
  // Known values are struck out over the whole line (it costs what it measures), before cutting it.
  let line = cutBeforeCleaning(redactValues(text, secrets));
  line = line
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1***@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 ***");
  line = maskNamedValues(line).replace(
    new RegExp(`(--[\\w.-]*(?:${SECRET_NAME.source})[\\w.-]*)(\\s+)(?!-)${VALUE}`, "gi"),
    "$1$2***",
  );
  return line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}…` : line;
}

/** Cleans a text of several lines (the tail of an output), line by line. */
export function cleanText(text, secrets = []) {
  return String(text ?? "")
    .split("\n")
    .map((line) => cleanLine(line.replace(/\r/g, ""), secrets))
    .join("\n");
}

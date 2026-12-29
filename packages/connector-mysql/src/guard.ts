/**
 * Which text may get to run. It is one of the layers of read-only (ADR 0233): the others are
 * preparing the statement (one that delivers no columns is not run) and the server's read-only
 * transaction.
 */

/** The words a read starts with. A parenthesis opens a read in parentheses. */
const READ_STARTS = new Set([
  "select",
  "with",
  "show",
  "describe",
  "desc",
  "explain",
  "values",
  "table",
]);

/** A blank space, or a control character, as the server separates them. */
const isBlank = (char: string): boolean => char !== "" && (char <= " " || /\s/.test(char));

/**
 * The first word of the query, in lowercase, skipping spaces and comments. `"("` if it starts with
 * a parenthesis. `undefined` if it cannot be said: it starts with a comment the server runs (`/*!`
 * or `/*M!`), an unclosed comment or something that is not a word.
 */
export function firstWordOf(sql: string): string | undefined {
  let at = 0;
  while (at < sql.length) {
    const char = sql.charAt(at);
    if (isBlank(char)) {
      at += 1;
    } else if (char === "#" || (sql.startsWith("--", at) && isDashComment(sql, at))) {
      const end = sql.indexOf("\n", at);
      at = end < 0 ? sql.length : end + 1;
    } else if (sql.startsWith("/*", at)) {
      if (sql.startsWith("/*!", at) || /^\/\*M!/i.test(sql.slice(at, at + 4))) return undefined;
      const end = sql.indexOf("*/", at + 2);
      if (end < 0) return undefined;
      at = end + 2;
    } else if (char === "(") {
      return "(";
    } else {
      return /^[A-Za-z_]+/.exec(sql.slice(at, at + 32))?.[0]?.toLowerCase();
    }
  }
  return undefined;
}

/** MySQL reads `--` as a comment only if a blank or the end of the text follows it. */
function isDashComment(sql: string, at: number): boolean {
  const next = sql.charAt(at + 2);
  return next === "" || isBlank(next);
}

/** Does it start like a read? What does not (an `analyze`, a `set statement … for`) is not run. */
export function startsAsRead(sql: string): boolean {
  const word = firstWordOf(sql);
  return word !== undefined && (word === "(" || READ_STARTS.has(word));
}

/**
 * `SET_VAR` in an optimizer hint (`/*+ … *\/`) changes a session setting only while that query
 * runs, and restores it on finishing. With the time zone, the server would write instants in
 * another zone and no trace would be left to notice it, so the query is rejected.
 */
export function changesSettingsByHint(sql: string): boolean {
  // A single pass: a person writes the text and it cannot cost more than its length.
  const text = sql.toUpperCase();
  let at = text.indexOf("/*+");
  while (at >= 0) {
    const end = text.indexOf("*/", at + 3);
    if (text.slice(at + 3, end < 0 ? text.length : end).includes("SET_VAR")) return true;
    // Without a closing, what follows was already looked at whole.
    if (end < 0) return false;
    at = text.indexOf("/*+", end + 2);
  }
  return false;
}

/**
 * `LOAD_FILE` delivers the content of a server file to an account with the `FILE` privilege, and
 * for the server that is reading: neither the read-only transaction nor the prepared statement stop
 * it. Every text that names it is rejected, also inside a text or a comment: comments do not split
 * a function name, so there is no other way to write it.
 */
export function readsServerFiles(sql: string): boolean {
  return /load_file/i.test(sql);
}

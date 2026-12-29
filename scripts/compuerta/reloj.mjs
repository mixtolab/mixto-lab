// K2 of ADR 0139: test lines that wait for a while or read the clock depend on how long the machine
// takes, and ask for their reason. They are not all the deadlines: a `{ timeout: 30_000 }` is a
// limit and not a wait, and comparing one number with another does not say it is a time.

import { withoutComments } from "./estatica.mjs";

// Built in pieces, like the other marks: this file does not write them out whole.
const SLEEP_SQL = ["pg", "sleep"].join("_");

/** What is looked for in the code, with strings and comments masked. */
const IN_CODE = [
  ["wait", /\b(setTimeout|setInterval|waitForTimeout|sleep|delay)\s*\(/],
  [
    "measured time",
    /\bDate\s*\.\s*now\s*\(|\bperformance\s*\.\s*now\s*\(|\bprocess\s*\.\s*(hrtime|uptime)\b|\bnew\s+Date\s*\(\s*\)\s*\.\s*(getTime|valueOf)\b/,
  ],
];
/**
 * What goes inside a string and is looked for in the line without its comments: SQL's wait and
 * node's timers module, which can be imported under another name (`setTimeout as pause`).
 */
const IN_TEXT = new RegExp(`\\b${SLEEP_SQL}\\w*\\s*\\(|["']node:timers/promises["']`);

/**
 * What kind of clock dependency a line carries, or null. `text` is the line as it is and `masked`
 * the same one with the content of strings, templates and comments masked (`codigo.mjs`).
 */
export function dependsOnClock(text, maskedText) {
  for (const [sort, pattern] of IN_CODE) if (pattern.test(maskedText)) return sort;
  return IN_TEXT.test(withoutComments(text)) ? "wait" : null;
}

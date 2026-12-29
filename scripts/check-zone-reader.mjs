// Single zone reader rule (ADR 0187): the clock time of a time zone is read only by
// `packages/core/src/zone-clock.ts`, and written for people only by `packages/core/src/format.ts`.
// It fails if, outside those two files, the product's code:
//   1. names `DateTimeFormat`, also to read the device's zone (that is `deviceTimeZone`, of the
//      reader);
//   2. names `Temporal`, which can also read a zone.
// It is stricter than "a `DateTimeFormat` with `timeZone`": the options may arrive in a
// variable, and that is not seen in the text. It has no exceptions: a file that needs to read a zone
// uses the reader. It does not read comments.
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { codeLines, FORMAT_MODULE, isProductCode, productFiles } from "./check-format.mjs";

export const ZONE_READER = "packages/core/src/zone-clock.ts";

/** The only ones that ask about a zone: the reader, and the function that writes values. */
export const ZONE_READERS = new Set([ZONE_READER, FORMAT_MODULE]);

const NAMES = /\b(DateTimeFormat|Temporal)\b/g;

/** The zone reads of a text: `{ line, use }`. */
export function zoneReads(text) {
  const code = codeLines(text).join("\n");
  const found = [];
  for (const match of code.matchAll(NAMES)) {
    const at = match.index;
    const line = code.slice(0, at).split("\n").length;
    found.push({ line, use: match[1] });
  }
  return found;
}

/** `files`: `[path with /, text]`. Returns the problems, one per line. */
export function zoneReaderProblems(files) {
  const problems = [];
  for (const [path, text] of files) {
    if (ZONE_READERS.has(path) || !isProductCode(path)) continue;
    for (const { line, use } of zoneReads(text)) {
      problems.push(`${path}:${line}: ${use} reads a zone outside ${ZONE_READER}`);
    }
  }
  return problems;
}

if (calledDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const problems = zoneReaderProblems(productFiles(root));
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("Single zone reader: nobody else reads a zone.");
}

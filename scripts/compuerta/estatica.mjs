// The rules that show in the diff, without running anything (ADR 0119). They are the first net: the
// one that catches what is written on purpose. The second is the run, which catches what is written
// some other way.

import { comparedWithItself, mask } from "./codigo.mjs";
import { addedLines, removedLines, show } from "./git.mjs";
import { isTestFile, isTestSide, isVitestConfig } from "./lado-de-pruebas.mjs";
import { WHERE_PORTS_GO, writesAPort } from "./puertos.mjs";
import { dependsOnClock } from "./reloj.mjs";

// The marks are built in pieces so that this file does not contain them written out: whoever writes
// a rule must not be able to trigger it.
const SKIP = ["s", "kip"].join("");
const skipMarks = new RegExp(
  [
    `\\.(${SKIP}|only|todo|fixme)\\b`,
    // These are function names: they count when used as such (called, with a dot, a generic type, a
    // template, `?.` or `!` after them), and not as part of another word or of a hyphenated name.
    // With a plain word boundary, a CSS grid that repeats "auto" columns with a hyphen and the word
    // for fitting them was taken for an isolated test, and so was a sentence in the name of a test.
    `(?<![-\\w$])(${SKIP}If|runIf|xit|xdescribe|xtest|fit|fdescribe)(?=\\s*(?:[(.\x60<]|\\?\\.|!\\s*\\())`,
    `\\[\\s*["'](${SKIP}|${SKIP}If|runIf|only|todo|fixme)["']\\s*\\]`,
    `\\b${SKIP}\\s*:`,
    `\\{\\s*${SKIP}\\b`,
    "\\btodo\\s*:",
  ].join("|"),
);

const BIOME = ["biome", "ignore"].join("-");
const TS_IGNORE = ["@ts", "ignore"].join("-");
const TS_EXPECT = ["@ts", "expect", "error"].join("-");
const TS_NOCHECK = ["@ts", "nocheck"].join("-");
const suppressionMarks = new RegExp(
  [BIOME, TS_IGNORE, TS_EXPECT, TS_NOCHECK]
    .map((marker) => marker.replaceAll("-", "\\-"))
    .join("|"),
  "g",
);

const assertions =
  /\bexpect\s*[(.]|\bexpectTypeOf\b|\bassert\s*[(.]|\bassert\.[a-zA-Z]+|\bt\.assert\b/g;

// What leaves "require assertions" without effect from the code of a test or of a helper: changing
// vitest's configuration on the fly, or running tests at the same time (vitest counts the assertions
// of all of them together, and one with none passes with another's). Built in pieces, like above.
const RUNNING = ["set", "Config"].join("");
const CONCURRENT = ["con", "current"].join("");
const disablingMarks = new RegExp(
  [`\\b${RUNNING}\\b`, `\\.${CONCURRENT}\\b`, `\\b${CONCURRENT}\\s*:`].join("|"),
);

const isCode = (filePath) => /\.[cm]?[jt]sx?$/.test(filePath);

// A text that is the name of a mark is kept: it is what goes in `it["…"]`.
const MARK_NAME = new RegExp(`^(${SKIP}|${SKIP}If|runIf|only|todo|fixme)$`);
// With this on the line there is no certainty about where a text starts: a template (its backtick or
// a `${`), the end of a block comment or a line ending that is not the diff's `\n`.
const IN_DOUBT = /`|\$\{|\*\/|[\r\u2028\u2029]/;

/**
 * The line without the content of its "…" and '…' strings about which there is no doubt: a title
 * that says "de todo: …" is not a mark. At the slightest doubt it stays as it is, and is looked at
 * whole: this rule is the only one that sees an end-to-end test or some tests running at once, so
 * flagging too much is preferable to missing a mark. That is why it is not `mask` (`codigo.mjs`),
 * which is not a parser. Nothing is forgiven in a file with JSX, nor from the first `/` or `<`
 * outside a string (a regular expression, a comment, a tag).
 */
function withoutStrings(text, { filePath = "", previousLine = "" } = {}) {
  if (/\.[jt]sx$/.test(filePath) || IN_DOUBT.test(text) || previousLine.endsWith("\\")) return text;
  let output = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "/" || c === "<") return output + text.slice(i);
    if (c !== '"' && c !== "'") {
      output += c;
      continue;
    }
    let end = i + 1;
    while (end < text.length && text[end] !== c) end += text[end] === "\\" ? 2 : 1;
    if (end >= text.length) return output + text.slice(i);
    const inside = text.slice(i + 1, end);
    output += c + (MARK_NAME.test(inside) ? inside : "") + c;
    i = end;
  }
  return output;
}

/**
 * Whether a line added to a test skips, isolates or leaves a test pending (cannot be declared).
 * `filePath` is the file's path and `previousLine` the line that comes before in it.
 */
export function addsSkipMark(text, where) {
  return skipMarks.test(withoutComments(withoutStrings(text, where)));
}

/**
 * What is left of a line once its comments are removed. A line is not a comment just because it
 * starts with one: code can come after a block comment that closes.
 */
export function withoutComments(text) {
  const withoutBlocks = text.replace(/\/\*.*?\*\//g, " ");
  if (/^\s*(\/\/|\/\*|\*)/.test(withoutBlocks)) return "";
  return withoutBlocks;
}

const isComment = (text) => withoutComments(text).trim() === "";

function count(text, pattern) {
  return text === null ? 0 : (text.match(pattern) ?? []).length;
}

/**
 * The text rules on what the PR changed with respect to main. Returns the reds (they cannot be
 * declared) and the findings (they can, with a reason).
 */
export function textRules({ cwd, main, tip, changes }) {
  const reds = [];
  const findings = [];
  const notices = [];
  for (const change of changes) {
    const { status, filePath, previousPath } = change;
    if (status === "D") continue;
    try {
      check(status, filePath, previousPath);
    } catch (error) {
      // A read that fails cuts the gate short: there is no knowing what changed in this file.
      throw new Error(`Could not read ${filePath} for the text rules: ${error.message}`);
    }
  }
  return { reds, findings, notices };

  function checkAssertions(filePath, previousPath) {
    const touched = addedLines(cwd, main, tip, filePath, previousPath).map((l) => l.number);
    if (touched.length === 0) return;
    let ownOnes;
    try {
      ownOnes = comparedWithItself(show(cwd, tip, filePath));
    } catch (error) {
      // Not declarable: with a file that could not be read there is no knowing what it compares.
      reds.push(`${filePath}: could not be read to check its assertions: ${error.message}`);
      return;
    }
    const flaggedOnes = ownOnes.filter((a) => touched.some((n) => n >= a.from && n <= a.until));
    if (flaggedOnes.length === 0) return;
    findings.push({
      kind: "contra-si-misma",
      key: filePath,
      file: filePath,
      message: flaggedOnes
        .map((a) => `${filePath}:${a.from} compares a value with itself: ${a.text}`)
        .join("\n    "),
    });
  }

  function checkClock(filePath, previousPath) {
    const addedOnes = addedLines(cwd, main, tip, filePath, previousPath);
    if (addedOnes.length === 0) return;
    let maskedLines;
    try {
      maskedLines = mask(show(cwd, tip, filePath)).split("\n");
    } catch (error) {
      // If the reader already said it while checking its assertions, it is the same file and reason.
      if (!reds.some((r) => r.startsWith(`${filePath}: could not be read`))) {
        reds.push(`${filePath}: could not be read to check its waits: ${error.message}`);
      }
      return;
    }
    const flaggedOnes = [];
    for (const { number, text } of addedOnes) {
      const sort = dependsOnClock(text, maskedLines[number - 1] ?? "");
      if (sort !== null)
        flaggedOnes.push(`${filePath}:${number} (${sort}): ${text.trim().slice(0, 160)}`);
    }
    if (flaggedOnes.length === 0) return;
    findings.push({
      kind: "reloj",
      key: filePath,
      file: filePath,
      message: `New test lines that depend on the clock:\n    ${flaggedOnes.join("\n    ")}`,
    });
  }

  function checkPorts(filePath, previousPath) {
    const flaggedOnes = addedLines(cwd, main, tip, filePath, previousPath)
      .filter(({ text }) => writesAPort(withoutComments(text)))
      .map(({ number, text }) => `${filePath}:${number}: ${text.trim().slice(0, 160)}`);
    if (flaggedOnes.length === 0) return;
    findings.push({
      kind: "puerto",
      key: filePath,
      file: filePath,
      message: `Ports written outside ${WHERE_PORTS_GO}:\n    ${flaggedOnes.join("\n    ")}`,
    });
  }

  function check(status, filePath, previousPath) {
    // No test is skipped, isolated or left pending (cannot be declared). The text net looks at the
    // test files; a helper that skips something is seen by the run, which lets no skipped test
    // through.
    if (isTestFile(filePath) && isCode(filePath)) {
      const lines = show(cwd, tip, filePath).split("\n");
      for (const { number, text } of addedLines(cwd, main, tip, filePath, previousPath)) {
        if (addsSkipMark(text, { filePath, previousLine: lines[number - 2] })) {
          reds.push(
            `${filePath}:${number} adds a mark that skips, isolates or leaves a test pending ` +
              `(cannot be declared): ${text.trim()}`,
          );
        }
      }
    }

    // Nothing on the test side leaves "require assertions" without effect (cannot be declared). The
    // configuration does not come in here: its resolved form is checked by the gate's reporter.
    if (isTestSide(filePath) && isCode(filePath) && !isVitestConfig(filePath)) {
      for (const { number, text } of addedLines(cwd, main, tip, filePath, previousPath)) {
        if (disablingMarks.test(withoutComments(text))) {
          reds.push(
            `${filePath}:${number} changes vitest's configuration on the fly or runs tests at the same time, ` +
              `and then "require assertions" stops applying (cannot be declared): ${text.trim()}`,
          );
        }
      }
    }

    // An assertion comparing a value with itself always passes (K1, ADR 0139). Only the ones the PR
    // writes or touches; those already on main and left untouched, no.
    if (isTestSide(filePath) && isCode(filePath)) checkAssertions(filePath, previousPath);

    // A wait or a measured time the PR writes asks for its reason (K2, ADR 0139).
    if (isTestSide(filePath) && isCode(filePath)) checkClock(filePath, previousPath);

    // A port written into a test is state shared between runs (K3, ADR 0139).
    if (isTestSide(filePath) && isCode(filePath) && filePath !== WHERE_PORTS_GO) {
      checkPorts(filePath, previousPath);
    }

    // A test that existed cannot end up with fewer assertions.
    if (status !== "A" && isTestFile(filePath)) {
      const before = count(show(cwd, main, previousPath ?? filePath), assertions);
      const afterwards = count(show(cwd, tip, filePath), assertions);
      if (afterwards < before) {
        findings.push({
          kind: "afloja",
          key: filePath,
          file: filePath,
          message: `${filePath} has fewer assertions than on main (${before} → ${afterwards})`,
        });
      }
    }

    // Lint and type suppressions do not go up without a reason.
    if (isCode(filePath)) {
      const before = count(show(cwd, main, previousPath ?? filePath), suppressionMarks);
      const afterwards = count(show(cwd, tip, filePath), suppressionMarks);
      if (afterwards > before) {
        findings.push({
          kind: "supresion",
          key: filePath,
          file: filePath,
          message: `${filePath} adds lint or type suppressions (${before} → ${afterwards})`,
        });
      }
    }

    // In a vitest configuration only the table of connection reservations changes without a reason.
    if (isVitestConfig(filePath) && status === "A") {
      // A new configuration in a package that already existed changes how its tests run.
      const folder = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : ".";
      if (show(cwd, main, `${folder}/package.json`) !== null) {
        findings.push({
          kind: "config",
          key: filePath,
          file: filePath,
          message: `${filePath} is a new vitest configuration in a package that already existed`,
        });
      }
    }
    if (isVitestConfig(filePath) && status !== "A") {
      const lines = [
        ...addedLines(cwd, main, tip, filePath, previousPath).map((l) => l.text),
        ...removedLines(cwd, main, tip, filePath, previousPath),
      ];
      const others = lines.filter(
        (text) =>
          text.trim() !== "" &&
          !isComment(text) &&
          !/^\s*"[^"]+\.(test|spec)\.[cm]?[jt]sx?":\s*\d+,?\s*$/.test(text),
      );
      if (others.length > 0) {
        findings.push({
          kind: "config",
          key: filePath,
          file: filePath,
          message: `${filePath} changes something other than the table of connection reservations: ${others[0].trim()}`,
        });
      }
    }

    if (/^scripts\/compuerta\//.test(filePath)) {
      notices.push(
        `${filePath}: the change to the gate applies from the next PR, not to this one.`,
      );
    }
  }
}

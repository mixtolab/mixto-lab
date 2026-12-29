// K1 of ADR 0139: a new or changed test that also passes with main's code does not show that it
// fails without the change, and asks for its reason. Which ones they are is decided here; running
// them against main is the gate's job.

import { testSpan } from "./codigo.mjs";
import { withoutComments } from "./estatica.mjs";
import { addedLines, show } from "./git.mjs";

/**
 * For a test file of the PR, says whether the test of a line has inside its span any line the PR
 * added (not counting empty lines or comments).
 */
export function touchedLines({ cwd, main, tip, filePath, previousPath }) {
  const touched = addedLines(cwd, main, tip, filePath, previousPath)
    .filter((l) => withoutComments(l.text).trim() !== "")
    .map((l) => l.number);
  if (touched.length === 0) return () => false;
  const lines = show(cwd, tip, filePath).split("\n");
  return (line) => {
    if (line === null) return true;
    const { from, until } = testSpan(lines, line);
    return touched.some((n) => n >= from && n <= until);
  };
}

/**
 * Of what ran against main's code, the tests that have to be declared: those that passed and are
 * new (their name was not on main) or changed. `onMain(test)` says whether it was there;
 * `isTouched(line)`, whether the PR changed its span (with `null`, whether it changed anything in the
 * file: nobody can say a test without a line stayed the same, so when in doubt it is flagged).
 */
export function passWithMain({ tests, onMain, isTouched }) {
  const flaggedOnes = [];
  for (const testItem of tests) {
    if (testItem.status !== "passed") continue;
    if (!onMain(testItem)) flaggedOnes.push({ ...testItem, reason: "it is new" });
    else if (isTouched(testItem.line))
      flaggedOnes.push({ ...testItem, reason: "the PR changes it" });
  }
  return flaggedOnes;
}

// What the gate keeps of a test that fails (ADR 0206). Its trees and what the runs leave live in a
// temporary folder that is deleted at the end; without this, all that was left of a failure was the
// first line of the reason and nobody could see what had happened.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * Whether a package's vitest run failed in its phase: it did not finish, left no report, could not
 * be read, its configuration switches rules off or it left no test. With `failuresCount`, also a
 * test that did not pass or a file that did not load. In phase C those do not count: there a new
 * test that fails with main's code is what is expected.
 */
export function failed(run, { failuresCount }) {
  if (run.notFinished || run.withoutReport || run.problem) return true;
  if (run.switchedOff.length > 0 || run.tests.length === 0) return true;
  if (!failuresCount) return false;
  return run.failedFiles.length > 0 || run.tests.some((p) => p.status !== "passed");
}

/**
 * Whether a node:test file failed: it could not be read, did not finish or left no tests and, with
 * `failuresCount`, one of its tests did not pass. This is for each file that `runNode` returns.
 */
export function failedNode(file, { failuresCount }) {
  if (file.problem !== null || file.tests.length === 0) return true;
  return failuresCount && file.tests.some((p) => p.status !== "passed");
}

/**
 * Where to save, from what the caller asked for: `--guardar-en`, or else next to `--cuerpo`. With a
 * `--guardar-en` folder that already holds something, it saves into a new one inside it, so as not
 * to mix runs or overwrite anything. With neither of the two, `null`: there is nowhere to save.
 */
export function folderToSaveIn(options) {
  const requestedFolder = options["guardar-en"];
  if (requestedFolder !== undefined) {
    const folder = resolve(requestedFolder);
    mkdirSync(folder, { recursive: true });
    if (readdirSync(folder).length === 0) return folder;
    return mkdtempSync(join(folder, "corrida-"));
  }
  if (options.cuerpo !== undefined) {
    return mkdtempSync(join(dirname(resolve(options.cuerpo)), "compuerta-caidas-"));
  }
  return null;
}

/**
 * Copies the outputs of each package that failed (its report, its results file and its raw output)
 * and of each node:test file that failed (its raw output), one folder per phase, and returns the
 * reason that says so. It is only called when the result is red.
 */
export function saveFailures(failures, options) {
  const who = failures.map((c) => `${c.phase}: ${c.pkg}`).join(", ");
  let destination;
  try {
    destination = folderToSaveIn(options);
    if (destination === null) {
      return (
        `The output of the tests that failed (${who}) was not saved: --guardar-en is missing ` +
        "and there is no --cuerpo to leave it next to"
      );
    }
    for (const { phase, outputs } of failures) {
      const phaseFolder = join(destination, phase);
      mkdirSync(phaseFolder, { recursive: true });
      for (const file of outputs.filter((s) => s !== null && existsSync(s))) {
        cpSync(file, join(phaseFolder, basename(file)));
      }
    }
  } catch (error) {
    return `The output of the tests that failed (${who}) could not be saved${destination ? ` to ${destination}` : ""}: ${error.message}`;
  }
  return `The output of the tests that failed (${who}) is in ${destination}`;
}

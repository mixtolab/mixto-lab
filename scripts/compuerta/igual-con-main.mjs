// K1 of ADR 0139: a new or changed test that also passes with main's code does not show that it
// fails without the change, and asks for its reason. Which files run against main, what each run
// says and which tests have to be declared is decided here; running them is the job of whoever
// asks: the gate (phase C) and `scripts/check-against-main.mjs`, so that both say the same.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testSpan } from "./codigo.mjs";
import { findingsByFile } from "./declaracion.mjs";
import { withoutComments } from "./estatica.mjs";
import { addedLines, show } from "./git.mjs";
import {
  isNodeTest,
  isTestFile,
  isTestSide,
  isWalk,
  packageFolder,
  packageOf,
} from "./lado-de-pruebas.mjs";
import { testsNotJudged } from "./paquetes-nuevos.mjs";

/**
 * Of what the PR changes, the test files that run against main's code. `fromPr` maps each to its
 * change; `notRun` are the test files of no package with vitest and no node:test of `scripts/` or
 * `deploy/` (for example, `deploy/server/…`), and `walks` counts the end-to-end ones.
 */
export function testsForMain(changes, tipPackages) {
  const fromPr = new Map();
  const byPackage = new Map();
  const nodeOnes = [];
  const notRun = [];
  let walks = 0;
  for (const c of changes) {
    if (c.status === "D" || !isTestFile(c.filePath)) continue;
    if (isWalk(c.filePath)) {
      walks += 1;
      continue;
    }
    if (isNodeTest(c.filePath)) {
      fromPr.set(c.filePath, c);
      nodeOnes.push(c.filePath);
      continue;
    }
    const pkg = packageOf(c.filePath, tipPackages);
    if (pkg === null) {
      notRun.push(c.filePath);
      continue;
    }
    fromPr.set(c.filePath, c);
    const list = byPackage.get(pkg) ?? [];
    list.push(c.filePath.slice(pkg.length + 1));
    byPackage.set(pkg, list);
  }
  return { fromPr, byPackage, nodeOnes, walks, notRun };
}

/**
 * Of a package main does not have (not one file in its folder) there is no code of main to run its
 * tests against: they are set apart in `filesNotOnMain`. One main does have and whose package.json
 * cannot be read is red: it is not the same as not existing.
 */
export function leaveOutNewPackages({ treeC, byPackage, newPackages }) {
  const kept = new Map(byPackage);
  const filesNotOnMain = new Map();
  const reds = [];
  for (const [pkg, files] of byPackage) {
    if (newPackages.has(pkg)) {
      filesNotOnMain.set(
        pkg,
        files.map((a) => `${pkg}/${a}`),
      );
      kept.delete(pkg);
      continue;
    }
    try {
      JSON.parse(readFileSync(join(treeC, pkg, "package.json"), "utf8"));
    } catch (error) {
      reds.push(
        `C: ${pkg} exists on main and its package.json cannot be read there: ${error.message}`,
      );
      kept.delete(pkg);
    }
  }
  return { byPackage: kept, filesNotOnMain, reds };
}

/**
 * A test of a package main has that names something of the test side of a package main does not
 * have fails in C because that did not reach the tree, not because of main's code: it does not count
 * as failing with main, and the PR gives its reason (ADR 0179). It is not run.
 */
export function leaveOutNotJudged({
  headDir,
  changes,
  byPackage,
  nodeOnes,
  newPackages,
  tipFiles,
}) {
  const unjudged = testsNotJudged({
    tree: headDir,
    tests: [
      ...[...byPackage].flatMap(([p, testPaths]) => testPaths.map((a) => `${p}/${a}`)),
      ...nodeOnes,
    ],
    // The support files the PR adds or changes. Neither other tests nor what is in `e2e/`: C does
    // not run end-to-end tests, and what only they use does not change what C judges.
    changedOnes: changes
      .filter(
        (c) =>
          c.status !== "D" &&
          isTestSide(c.filePath) &&
          !isTestFile(c.filePath) &&
          !/(^|\/)e2e\//.test(c.filePath) &&
          !newPackages.has(packageFolder(c.filePath)),
      )
      .map((c) => c.filePath),
    newPackages,
    prFiles: new Set(tipFiles),
  });
  const kept = new Map();
  for (const [pkg, files] of byPackage) {
    const remaining = files.filter((a) => !unjudged.tests.has(`${pkg}/${a}`));
    if (remaining.length > 0) kept.set(pkg, remaining);
  }
  return {
    byPackage: kept,
    nodeOnes: nodeOnes.filter((a) => !unjudged.tests.has(a)),
    unknown: unjudged.tests,
    supportFindings: unjudged.supports.map(({ file, reason }) => ({
      kind: "igual-con-main-archivo",
      key: file,
      file,
      message: reason,
    })),
  };
}

/** What is declared for a file whose tests nobody can tell apart. */
export function unknownFinding(file, reason) {
  return {
    kind: "igual-con-main-archivo",
    key: file,
    file,
    message: `It could not be known which tests of ${file} pass with main's code: ${reason}`,
  };
}

/**
 * What a package's run against main's code says. `{ unknown, reason }`: it hung or ended without
 * saying what failed, so its files are declared whole. `{ problem }`: nothing could be read, which
 * is red. Otherwise `files`, each with its tests and, when it did not load or a hook failed, why.
 */
export function readPackageRun({ pkg, files, run, reasonOfUnfinished }) {
  const paths = files.map((a) => `${pkg}/${a}`);
  if (run.notFinished || run.unexplained) {
    const reason = run.notFinished
      ? reasonOfUnfinished(run.notFinished)
      : run.problem.split("\n")[0];
    return { unknown: paths, reason };
  }
  if (run.problem) return { problem: run.problem };
  const broken = new Map(run.failedFiles.map((f) => [f.file, f.message]));
  return {
    files: paths.map((file) => ({
      file,
      tests: run.tests.filter((p) => p.file === file),
      broken: broken.get(file) ?? null,
    })),
  };
}

/**
 * The same for the node:test files. `namesInPr(file)` are the names of its tests with the PR's code:
 * a file of which none of them ran did not load.
 */
export function readNodeRun({ files, run, namesInPr }) {
  const incomplete = new Set(run.incomplete.map((i) => i.file));
  const declarable = new Set(run.incomplete.map((i) => i.problem));
  return {
    unknown: run.incomplete.map(({ file, problem }) => ({ file, reason: problem.split("\n")[0] })),
    problems: run.problems.filter((p) => !declarable.has(p)),
    files: files
      .filter((file) => !incomplete.has(file))
      .map((file) => {
        const tests = run.tests.filter((p) => p.file === file);
        const names = namesInPr(file);
        return { file, tests, loaded: names.size === 0 || tests.some((p) => names.has(p.name)) };
      }),
  };
}

/** The name a test had on main: its file may have moved. */
export function idOnMain(fromPr, test) {
  return `${fromPr.get(test.file)?.previousPath ?? test.file} :: ${test.name}`;
}

/** Of the tests of one file that ran against main's code, those to declare. `change` is the file's. */
export function flaggedInFile({ cwd, main, tip, change, tests, onMain }) {
  const isTouched =
    change.status === "A"
      ? () => true
      : touchedLines({
          cwd,
          main,
          tip,
          filePath: change.filePath,
          previousPath: change.previousPath,
        });
  return passWithMain({ tests, onMain, isTouched });
}

/** The findings of the tests to declare, with the file and line of each. */
export function flaggedFindings(flaggedOnes) {
  return findingsByFile(
    flaggedOnes.map((p) => {
      const where = `${p.file}:${p.line} (${p.reason})`;
      return { ...p, message: where, where };
    }),
    "igual-con-main",
    "igual-con-main-archivo",
    "A new or changed test also passes with main's code",
  );
}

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

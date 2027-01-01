// Phase A of the gate (ADR 0119): the tests of main, as they are there, run against the PR's code,
// and what fails says that something main did has changed. Which of them run and what each run says
// is decided here; running them is the job of whoever asks: the gate and
// `scripts/check-against-main.mjs`, so that both say the same.

import { findingsByFile } from "./declaracion.mjs";
import { dependentsOf } from "./ejecutar.mjs";
import {
  isNodeTest,
  isTestFile,
  isTestSide,
  isVitestConfig,
  packageOf,
} from "./lado-de-pruebas.mjs";

/**
 * Of what the PR changes, the tests of main that run against its code. `jobs` are the vitest runs,
 * with their files or, with none, the whole package; `nodeOnes`, the node:test files by the name they
 * have on main. `whole` maps each package that runs whole to the changed files that ask for it.
 */
export function testsOfMain({ changes, mainPackages, tipPackages, graphs }) {
  const whole = new Map();
  const runWhole = (pkg, cause) => whole.set(pkg, [...(whole.get(pkg) ?? []), cause]);
  const byPackage = new Map();
  const nodeOnes = new Set();
  for (const c of changes) {
    const mainPath = c.status === "A" ? null : (c.previousPath ?? c.filePath);
    const testSide = isTestSide(c.filePath) || (mainPath !== null && isTestSide(mainPath));
    if (!testSide) continue;
    if (mainPath !== null && isNodeTest(mainPath)) {
      nodeOnes.add(mainPath);
      continue;
    }
    // The end-to-end tests and their support are not vitest's: they are compared by their list.
    if (mainPath !== null && /(^|\/)(e2e\/|playwright\.config\.)/.test(mainPath)) continue;
    const pkg = packageOf(mainPath ?? c.filePath, mainPackages);
    if (pkg === null) continue;
    if (mainPath === null) {
      // What the PR adds, main does not have: no test of main uses it. The exception is the vitest
      // configuration of a package that had none: it changes how all its tests run.
      if (isVitestConfig(c.filePath)) runWhole(pkg, c.filePath);
      continue;
    }
    if (isTestFile(mainPath)) {
      const list = byPackage.get(pkg) ?? new Set();
      list.add(mainPath.slice(pkg.length + 1));
      byPackage.set(pkg, list);
    } else if (isVitestConfig(mainPath)) {
      // A configuration only affects its own package.
      runWhole(pkg, mainPath);
    } else {
      // A test helper is used by other packages: the ones depending on its own run too.
      runWhole(pkg, mainPath);
      for (const other of dependentsOf(pkg, graphs)) runWhole(other, mainPath);
    }
  }
  const jobs = [];
  for (const pkg of mainPackages.filter((p) => tipPackages.includes(p))) {
    if (whole.has(pkg)) jobs.push({ pkg, files: [] });
    else if (byPackage.has(pkg)) jobs.push({ pkg, files: [...byPackage.get(pkg)] });
  }
  return { jobs, nodeOnes: [...nodeOnes], whole };
}

/**
 * What the vitest runs of main's tests say: the files that no longer load, which are declared whole,
 * and the tests that fail or are skipped.
 */
export function readRunsOfMain(runs) {
  const broken = [];
  const failing = [];
  const skipped = [];
  for (const run of runs) {
    const brokenFiles = new Set(run.failedFiles.map((f) => f.file));
    for (const f of run.failedFiles) {
      broken.push({ file: f.file, message: f.message });
    }
    for (const p of run.tests) {
      if (p.status === "failed") failing.push(p);
      // What was skipped because its file failed is already said above (and is declared by file).
      else if (p.status !== "passed" && !brokenFiles.has(p.file)) skipped.push(p);
    }
  }
  return { broken, failing, skipped };
}

const behaviour = (tests, text) =>
  findingsByFile(tests, "cambia-conducta", "cambia-conducta-archivo", text);

/** The findings of what `readRunsOfMain` read. */
export function behaviourFindings({ broken, failing, skipped }) {
  return [
    ...broken.map((f) => ({
      kind: "cambia-conducta-archivo",
      key: f.file,
      file: f.file,
      message: `Main's test ${f.file} no longer loads, or one of its hooks fails, with the PR's code: ${f.message.split("\n")[0]}`,
    })),
    ...behaviour(failing, "A test of main fails with the PR's code"),
    // A test of main that is skipped with the PR's code stopped checking something: it is declared as
    // a change of behaviour (the PR's own, in P, can never be skipped).
    ...behaviour(skipped, "A test of main is skipped with the PR's code"),
  ];
}

/** The same for the node:test files of main: there only what fails says something. */
export function nodeBehaviourFindings(tests) {
  return behaviour(
    tests.filter((p) => p.status === "failed"),
    "A test of main (node:test) fails with the PR's code",
  );
}

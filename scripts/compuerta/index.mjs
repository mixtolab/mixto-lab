#!/usr/bin/env node
// The test gate (ADR 0119). It runs from a copy of origin/main, never from the PR's tree: it is
// launched by `~/.mixto/compuerta.sh`, which takes it out with `git archive`. Whatever a PR changes
// in this script applies to the next PR, not to itself.
//
//   node index.mjs --arbol <folder with the PR already merged with main> --main <main's revision>
//                  [--pr <number> | --cuerpo <file>] [--declaracion <file>]
//                  [--guardar-en <folder>]
//                  [--parte k/n --dejar-en <folder> | --juntar <folder>]   (see reparto.mjs)
//                  [--short]   (see corta.mjs)
//
// On red, the output of the vitest packages and node:test files that failed in P, A, C or under load
// is copied to `--guardar-en` or, without it, next to `--cuerpo` (ADR 0206). With everything green
// nothing is saved.
//
// Exits with 0 if everything is green (with or without declared changes) and with 1 if something
// cannot be accepted. With 3, if it could not read the PR's description: it judged nothing (ADR
// 0139). With 2, if it could not run.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  commitGit,
  copyTree,
  initGit,
  installDependencies,
  list,
  overlayTestSide,
  restoreFromMain,
} from "./arboles.mjs";
import { startLoad } from "./carga.mjs";
import {
  isGateTest,
  missingFromRun,
  NOT_LOOKED_AT,
  POSSIBLE_BUG,
  prepareServices,
  SHORT_FLAG,
} from "./corta.mjs";
import { crossCheck, readDeclarations, useUnderLoadOnes } from "./declaracion.mjs";
import { readDescription, UnreadableDescription } from "./descripcion.mjs";
import {
  dependentsOf,
  inParallel,
  killAll,
  listVitest,
  PARALLEL,
  packageGraph,
  packagesWithVitest,
  runCommand,
  runVitest,
  setting,
} from "./ejecutar.mjs";
import { textRules } from "./estatica.mjs";
import {
  changes as changesOf,
  dirty,
  extract,
  files as filesOf,
  isAncestor,
  resolve,
} from "./git.mjs";
import { failed, failedNode, saveFailures } from "./guardar.mjs";
import { passWithMain, touchedLines } from "./igual-con-main.mjs";
import {
  isNodeTest,
  isTestFile,
  isTestSide,
  isVitestConfig,
  isWalk,
  packageFolder,
  packageOf,
  packagesNotOnMain,
} from "./lado-de-pruebas.mjs";
import { runNode } from "./nodetest.mjs";
import { testsNotJudged } from "./paquetes-nuevos.mjs";
import { listWalks } from "./recorridos.mjs";
import {
  createSplit,
  FILES_TO_SLICE,
  joinSlices,
  TIMES_UNDER_LOAD,
  weightOfList,
  weightOfPackage,
  weightOfScript,
} from "./reparto.mjs";
import { joinLeftovers, watchLeftovers } from "./residuos.mjs";
import { checkServices, JOINING_NEEDS_SERVICES, LIST_VARIABLE } from "./servicios.mjs";

const NO_ASSERTION = "expected any number of assertion";
/** How each step is named in the reason of a package that did not finish. */
const PHASE_NAME = {
  P: "the PR's tests",
  A: "main's tests against the PR's code",
  list: "while listing main's tests",
  C: "the new or changed tests against main's code",
  load: "the new or changed tests with the machine loaded",
};

function limitText(ms) {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round((ms / 60_000) * 10) / 10} min`;
}

/**
 * A single reason per package that did not finish, with what was left unrun and the path of its
 * trace. It is not a failure of its tests nor a change to declare: the result is red and the cause is
 * looked for in the trace (ADR 0129).
 */
function notFinishedReason(pkg, entries) {
  const parts = entries.map((e) => {
    let notRun = `${e.notRun} tests of main were left unrun`;
    if (e.notRun === null) notRun = "the tests of main left unrun could not be counted";
    if (e.phase === "C") notRun = "it could not be known which of its tests pass with main's code";
    if (e.phase === "load")
      notRun = "it could not be known whether its tests pass with the machine loaded";
    const trace = e.trace
      ? `trace: ${e.trace}`
      : `no trace (${e.noTraceReason ?? "it was not collected"})`;
    // The notice only exists in the gate's tests (ADR 0170): it is not said that a limit passed.
    const match = e.byNotice
      ? "it was cut because it reported it was hung"
      : `it passed the limit of ${limitText(e.limitMs)}`;
    return `${PHASE_NAME[e.phase] ?? e.phase} ${match} (${notRun}; ${trace})`;
  });
  return `${pkg} did not finish: ${parts.join("; ")}`;
}
/** How many lines of one same kind are printed before summarizing. */
const LINE_CAP = 25;

function readArguments(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    // The only argument without a value: the loop steps one instead of two.
    if (name === SHORT_FLAG) {
      options.short = true;
      i -= 1;
      continue;
    }
    if (!name.startsWith("--") || argv[i + 1] === undefined) {
      throw new Error(`Argument I do not understand: ${name}`);
    }
    options[name.slice(2)] = argv[i + 1];
  }
  return options;
}

/**
 * Whether some package of main declares `pg`: then there are tests that can leave databases behind,
 * and they have to be looked at. Main says so, so that a PR cannot switch the look off by removing
 * the dependency. A `package.json` that cannot be read counts as yes: there is no knowing, so it is
 * looked at.
 */
function declaresPg(base, mainFiles) {
  return mainFiles
    .filter((filePath) => /(^|\/)package\.json$/.test(filePath))
    .some((filePath) => {
      try {
        const pkg = JSON.parse(readFileSync(join(base, filePath), "utf8"));
        return ["dependencies", "devDependencies"].some((c) => pkg[c]?.pg !== undefined);
      } catch {
        return true;
      }
    });
}

/** The exit of "I could not read the description": neither green nor a red of what the PR declares. */
const NO_DESCRIPTION = 3;

function closeWithoutDescription(reason, short) {
  console.log(`\n== ${short ? "Short check" : "Test gate"} summary ==`);
  console.log(`  Could not read the PR's description: ${reason}`);
  console.log(
    "  Without it there is no knowing what the PR declares, so nothing was run or judged: it is not a red " +
      "of its declarations or of its tests. The gate has to be run again.",
  );
  console.log(`${short ? "SHORT CHECK" : "GATE"} RESULT: COULD NOT READ THE PR'S DESCRIPTION`);
  return NO_DESCRIPTION;
}

function truncate(lines) {
  if (lines.length <= LINE_CAP) return lines;
  return [...lines.slice(0, LINE_CAP), `… and ${lines.length - LINE_CAP} more`];
}

/** Groups failures by file: more than three in one are declared through the whole file. */
function findingsByFile(items, testKind, fileKind, text) {
  const perFile = new Map();
  for (const item of items) {
    const list = perFile.get(item.file) ?? [];
    list.push(item);
    perFile.set(item.file, list);
  }
  const findings = [];
  for (const [file, list] of perFile) {
    if (list.length > 3) {
      findings.push({
        kind: fileKind,
        key: file,
        file,
        message:
          `${text} in ${file}: ${list.length} tests (the first: ${list[0].name})` +
          (list[0].where ? `\n      ${list.map((i) => i.where).join("\n      ")}` : ""),
      });
    } else {
      for (const item of list) {
        findings.push({
          kind: testKind,
          key: item.id,
          file,
          message: `${text}: ${item.id}${item.message ? `\n      ${item.message.split("\n")[0]}` : ""}`,
        });
      }
    }
  }
  return findings;
}

/** What has to be removed come what may, also if the gate is cut by a signal. */
const cleanups = [];
process.on("exit", () => {
  killAll();
  for (const cleanUp of cleanups) {
    try {
      cleanUp();
    } catch {
      // carry on with the rest
    }
  }
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    console.error(
      `\nThe gate was cut (${signal}): it kills what it launched and removes its trees.`,
    );
    process.exit(130);
  });
}

async function execute() {
  const start = Date.now();
  const options = readArguments(process.argv.slice(2));
  if (!options.arbol || !options.main) {
    throw new Error(
      "Usage: index.mjs --arbol <folder> --main <revision> [--pr N | --cuerpo f] [--declaracion f] " +
        "[--guardar-en folder]",
    );
  }
  const short = options.short === true;
  if (short && (options.parte !== undefined || options.juntar !== undefined)) {
    throw new Error(`${SHORT_FLAG} runs on one machine: not with --parte or --juntar`);
  }
  const tree = realpathSync(options.arbol);
  const env = { ...process.env };
  const reds = [];
  const notices = [];
  const findings = [];
  const report = [];
  // What ran with the machine loaded: from there comes which load declarations hold.
  const ranUnderLoad = { tests: new Set(), files: new Set() };
  // The packages that passed their limit: package -> one entry per step. A single reason per package.
  const unfinished = new Map();
  // The packages that failed in a phase, with the paths of their outputs: if the result is red, they
  // are saved before removing the temporary folder (ADR 0206).
  const failures = [];
  const recordFailure = (phase, pkg, run, { failuresCount = true } = {}) => {
    if (failed(run, { failuresCount })) failures.push({ phase, pkg, outputs: run.outputs });
  };
  // The same with node:test, file by file: each one runs in its own process and leaves its output.
  const recordNodeFailures = (phase, files, { failuresCount = true } = {}) => {
    for (const a of files) {
      if (failedNode(a, { failuresCount }))
        failures.push({ phase, pkg: a.file, outputs: [a.output] });
    }
  };
  /** The packages whose vitest left no report in P: there is no knowing what changes in them either. */
  const packagesWithoutReport = new Set();
  const recordNotFinished = (notFinished, notRun) => {
    const entries = unfinished.get(notFinished.pkg) ?? [];
    entries.push({ ...notFinished, notRun });
    unfinished.set(notFinished.pkg, entries);
    notices.push(...notFinished.notices);
  };
  const notFinishedReasons = () =>
    [...unfinished].map(([pkg, entries]) => notFinishedReason(pkg, entries));
  const phase = (text) =>
    console.log(`\n== ${text} (${Math.round((Date.now() - start) / 1000)} s)`);
  const finish = (extra = []) => {
    reds.push(...extra, ...notFinishedReasons());
    return close(reds, [], notices, report, start, short);
  };

  phase("Before starting");
  let main;
  let tip;
  try {
    main = resolve(tree, options.main);
    tip = resolve(tree, "HEAD");
  } catch (error) {
    return finish([`Could not read main's revision or the tip: ${error.message}`]);
  }
  if (!isAncestor(tree, main, tip)) {
    return finish([
      `main (${main.slice(0, 7)}) is not inside this branch: bring main into the branch and run again.`,
    ]);
  }
  if (dirty(tree)) {
    return finish(["The tree has uncommitted changes: commit what you want to test."]);
  }
  // Whoever joins the parts runs no test, so it uses no service: each part looked at its own (ADR 0316).
  // The short check asks only for what the tests it runs use, and it does not know them yet.
  const errors =
    !short && (options.juntar === undefined || JOINING_NEEDS_SERVICES)
      ? await checkServices(env)
      : [];
  if (errors.length > 0) return finish(errors);

  const ghAbort = new AbortController();
  cleanups.push(() => ghAbort.abort());
  let description;
  try {
    description = await readDescription(options, { env, signal: ghAbort.signal });
  } catch (error) {
    if (!(error instanceof UnreadableDescription)) throw error;
    return closeWithoutDescription(error.message, short);
  }
  const { declarations, errors: declarationErrors } = readDeclarations(description);
  reds.push(...declarationErrors);
  const changes = changesOf(tree, main, tip);
  console.log(`main ${main.slice(0, 7)}, tip ${tip.slice(0, 7)}: ${changes.length} changed files`);

  // One machine or several (ADR 0301): it only changes where the long runs happen, never a rule.
  const split = createSplit(options, { main, tip });

  phase("Text rules");
  const text = textRules({ cwd: tree, main, tip, changes });
  reds.push(...text.reds);
  findings.push(...text.findings);
  notices.push(...text.notices);

  const tmp = mkdtempSync(join(tmpdir(), "compuerta-"));
  // If it is cut (the control is interrupted), it leaves nothing behind: `finally` does not run on a signal.
  cleanups.push(() => rmSync(tmp, { recursive: true, force: true }));
  try {
    phase("Working trees");
    const base = join(tmp, "base");
    const headDir = join(tmp, "cabeza");
    for (const folder of [base, headDir]) mkdirSync(folder);
    extract(tree, main, base);
    extract(tree, tip, headDir);
    const treeA = join(tmp, "a");
    const treeC = join(tmp, "c");
    const treeL = join(tmp, "l");
    copyTree(headDir, treeA);
    overlayTestSide(treeA, base);
    // Tree C starts as pure main: the list of main's tests comes from there. The PR's tests that main
    // can run are put on top of it after listing.
    copyTree(base, treeC);
    copyTree(headDir, treeL);
    // All of biome's configuration comes from main, not just the root one: a nested one of the PR
    // (`packages/x/biome.json`) switches off the lint of its folder just like changing the one above.
    restoreFromMain(treeL, base, (filePath) => /(^|\/)biome\.jsonc?$/.test(filePath));

    const mainFiles = filesOf(tree, main);
    // The PR's packages that main does not have: their tests do not go into tree C and phase C says
    // so instead of running them. A single reckoning for both things.
    const tipFiles = filesOf(tree, tip);
    const newPackages = packagesNotOnMain(mainFiles, tipFiles);
    const mainPackages = packagesWithVitest(base);
    const tipPackages = packagesWithVitest(headDir);
    if (tipPackages.length === 0) {
      reds.push("No package with vitest tests was found: nothing was tested.");
    }

    const testFiles = (folder) => {
      const files = list(folder).filter((f) => isTestFile(f) && !isWalk(f));
      return (pkg) =>
        files.filter((f) => f.startsWith(`${pkg}/`)).map((f) => f.slice(pkg.length + 1));
    };
    const filesInMain = testFiles(base);
    const filesInHead = testFiles(headDir);
    /** Runs vitest on each package, whole or in slices, and returns one run per package. */
    const runPackages = async (phaseName, jobs, filesOf, { times = 1, ...vitestOptions }) => {
      const units = jobs.map(({ pkg, files }) => {
        const toRun = files.length === 0 ? filesOf(pkg) : files;
        // Never more slices than files: vitest takes an empty slice as an error.
        const slices = toRun.length >= FILES_TO_SLICE ? Math.min(split.slices, toRun.length) : 1;
        return Array.from({ length: slices }, (_, i) => {
          const slice = slices === 1 ? null : `${i + 1}/${slices}`;
          return {
            key: slice === null ? pkg : `${pkg} ${slice}`,
            weight: times * weightOfPackage(pkg, toRun, i + 1, slices),
            start: () => runVitest({ ...vitestOptions, pkg, files, slice, phase: phaseName, env }),
          };
        });
      });
      const runs = await split.run(phaseName, units.flat(), {
        maximum: PARALLEL,
        empty: () => ({
          tests: [],
          failedFiles: [],
          switchedOff: [],
          outputs: [],
          problem: null,
        }),
      });
      return units.map((slices) => joinSlices(runs.splice(0, slices.length)));
    };
    const nodeUnits = (where, files, times, start) =>
      files.map((file) => ({
        key: file,
        weight: times * weightOfScript(file, statSync(join(where, file)).size),
        start: () => start(file),
      }));
    /** Runs node:test files, one unit each, and returns everything together. */
    const runNodeFiles = async (phaseName, { tree: where, files, times = 1, ...nodeOptions }) => {
      const runs = await split.run(
        phaseName,
        nodeUnits(where, files, times, (file) =>
          runNode({ tree: where, files: [file], env, ...nodeOptions }),
        ),
        {
          maximum: PARALLEL,
          empty: () => ({ tests: [], problems: [], incomplete: [], files: [] }),
        },
      );
      return {
        tests: runs.flatMap((r) => r.tests),
        problems: runs.flatMap((r) => r.problems),
        incomplete: runs.flatMap((r) => r.incomplete),
        files: runs.flatMap((r) => r.files),
      };
    };

    phase("Lint with main's configuration");
    if (!split.isPart) {
      const biome = setting("COMPUERTA_BIOME", join(tree, "node_modules", ".bin", "biome"));
      if (existsSync(biome)) {
        const r = await runCommand(biome, ["check", "."], {
          cwd: treeL,
          env,
          limitMs: 5 * 60 * 1000,
        });
        if (r.code !== 0) {
          reds.push(
            `biome check with main's biome configuration gives an error (cannot be declared):\n${r.output.slice(-1500)}`,
          );
        }
      } else {
        reds.push(
          `There is no biome at ${biome}: the lint with main's configuration did not run ` +
            "(cannot be declared). Install the tree's dependencies and run again.",
        );
      }
    }

    phase("Dependencies of the trees");
    const [failureA, failureC] = await Promise.all(
      [treeA, treeC].map(
        async (folder) => (await initGit(folder, env)) ?? (await installDependencies(folder, env)),
      ),
    );
    if (failureA !== null) return finish([failureA]);
    if (failureC !== null) return finish([failureC]);

    // The list of main's tests comes from pure main: its code, its configuration and its helpers. If
    // it came from a tree with something of the PR, whatever the PR changes outside the test side (the
    // data an `it.each` goes through, a configuration that excludes) would remove the test from both
    // lists at once and nobody would miss it. No service is required for listing: that list holds for
    // running, and main may not know a name that this PR introduces.
    // The longest test of all is one of the scripts, which run after those of the packages: its place is
    // set aside now, while there is room in every part to make up for it.
    const nodeTip = list(headDir).filter(isNodeTest).sort();
    split.plan("node-P", nodeUnits(tree, nodeTip, 1));
    phase("The list of main's tests, from pure main");
    const listEnv = { ...env };
    delete listEnv[LIST_VARIABLE];
    const listedPackages = mainPackages.filter((p) => tipPackages.includes(p));
    const mainLists = await split.run(
      "list",
      listedPackages.map((pkg) => ({
        key: pkg,
        weight: weightOfList(filesInMain(pkg).length),
        start: () =>
          listVitest({
            tree: treeC,
            pkg,
            outputFolder: join(tmp, "listas"),
            env: listEnv,
          }),
      })),
      {
        maximum: PARALLEL,
        empty: () => ({ ids: new Set(), problem: null, failedFiles: [] }),
      },
    );
    const mainIds = new Set();
    // Main's tests of each package, from its own list (not from a path prefix).
    const packageIds = new Map();
    mainLists.forEach((list, i) => {
      if (list.notFinished) recordNotFinished(list.notFinished, null);
      // From a list that failed without a single test there is no knowing how many the package has: not zero.
      else if (!list.problem || list.ids.size > 0) packageIds.set(listedPackages[i], list.ids);
    });
    for (const list of mainLists) {
      if (list.problem) reds.push(list.problem);
      for (const f of list.failedFiles) {
        reds.push(
          `Main's test ${f.file} does not load on main itself, so there is no knowing which tests it has: ${f.message.split("\n")[0]}`,
        );
      }
      for (const id of list.ids) mainIds.add(id);
    }
    // An empty list for a package with tests is not "nothing can disappear": it is not having looked.
    mainLists.forEach((list, i) => {
      if (list.notFinished || list.problem || list.failedFiles.length > 0) return;
      if (list.ids.size === 0) {
        reds.push(
          `The list of main's tests of ${listedPackages[i]} came out empty: there is no knowing whether any disappears`,
        );
      }
    });
    const walksOnMain = split.isPart
      ? { ids: null, problem: null }
      : await listWalks(treeC, listEnv);
    if (walksOnMain.problem) {
      reds.push(`Main's end-to-end tests cannot be listed on main itself: ${walksOnMain.problem}`);
    }
    overlayTestSide(treeC, headDir, newPackages);
    const commitFailure = await commitGit(treeC, env);
    if (commitFailure !== null) return finish([commitFailure]);

    // Which of main's tests A has to run. It is chosen before P: the short check asks for services
    // by what is going to run.
    const graphs = [packageGraph(base), packageGraph(headDir)];
    const renameMap = new Map(
      changes.filter((c) => c.status === "R").map((c) => [c.previousPath, c.filePath]),
    );
    const wholePackages = new Set();
    const byPackage = new Map();
    const changedNodeTests = new Set();
    for (const c of changes) {
      const mainPath = c.status === "A" ? null : (c.previousPath ?? c.filePath);
      const testSide = isTestSide(c.filePath) || (mainPath !== null && isTestSide(mainPath));
      if (!testSide) continue;
      if (mainPath !== null && isNodeTest(mainPath)) {
        changedNodeTests.add(mainPath);
        continue;
      }
      // The end-to-end tests and their support are not vitest's: they are compared by their list, below.
      if (mainPath !== null && /(^|\/)(e2e\/|playwright\.config\.)/.test(mainPath)) continue;
      const pkg = packageOf(mainPath ?? c.filePath, mainPackages);
      if (pkg === null) continue;
      if (mainPath === null) {
        // What the PR adds, main does not have: no test of main uses it. The exception is the vitest
        // configuration of a package that had none: it changes how all its tests run.
        if (isVitestConfig(c.filePath)) wholePackages.add(pkg);
        continue;
      }
      if (isTestFile(mainPath)) {
        const list = byPackage.get(pkg) ?? new Set();
        list.add(mainPath.slice(pkg.length + 1));
        byPackage.set(pkg, list);
      } else if (isVitestConfig(mainPath)) {
        // A configuration only affects its own package.
        wholePackages.add(pkg);
      } else {
        // A test helper is used by other packages: the ones depending on its own run too.
        wholePackages.add(pkg);
        for (const other of dependentsOf(pkg, graphs)) wholePackages.add(other);
      }
    }
    const removedPackages = mainPackages.filter((p) => !tipPackages.includes(p));
    const jobsA = [];
    for (const pkg of mainPackages.filter((p) => tipPackages.includes(p))) {
      if (wholePackages.has(pkg)) jobsA.push({ pkg, files: [] });
      else if (byPackage.has(pkg)) jobsA.push({ pkg, files: [...byPackage.get(pkg)] });
    }

    // The short check runs in P only the PR's new or changed tests (and whole what has a new
    // vitest setup or is new to main); the full gate, all of them.
    let jobsP = tipPackages.map((pkg) => ({ pkg, files: [] }));
    let nodeP = nodeTip;
    if (short) {
      const changed = changes.filter((c) => c.status !== "D").map((c) => c.filePath);
      jobsP = tipPackages.flatMap((pkg) => {
        const own = changed.filter((f) => f.startsWith(`${pkg}/`));
        if (newPackages.has(pkg) || own.some(isVitestConfig)) return [{ pkg, files: [] }];
        const files = own.filter((f) => isTestFile(f) && !isWalk(f));
        return files.length === 0
          ? []
          : [{ pkg, files: files.map((f) => f.slice(pkg.length + 1)) }];
      });
      // The guards of the repository read it without importing what changes: they always run.
      const touchesGate = changes.some((c) => c.filePath.startsWith("scripts/compuerta"));
      nodeP = nodeTip.filter((f) => touchesGate || changed.includes(f) || !isGateTest(f));
      const inJobs = (jobs, folder, filesOf) =>
        jobs.flatMap(({ pkg, files }) =>
          (files.length === 0 ? filesOf(pkg) : files).map((f) => join(folder, pkg, f)),
        );
      const lacking = await prepareServices(env, [
        ...inJobs(jobsP, tree, filesInHead),
        ...inJobs(jobsA, treeA, filesInMain),
        ...nodeP.map((f) => join(tree, f)),
      ]);
      if (lacking.length > 0) return finish(lacking);
    }

    // P: all the PR's tests, with the gate's rules.
    phase("P: the PR's tests with the gate's rules");
    const outputP = join(tmp, "salida-p");
    const runsP = await runPackages("P", jobsP, filesInHead, { tree, outputFolder: outputP });
    const runOfP = new Map(jobsP.map(({ pkg }, i) => [pkg, runsP[i]]));
    const testsP = [];
    // The tests of main of a package that did not finish in P did not run: they have not disappeared.
    const notRunIds = new Set();
    // Nor have those of one whose vitest died or did not start without leaving a report (ADR 0170).
    const noReportIds = new Set();
    runsP.forEach((run, i) => {
      const { pkg } = jobsP[i];
      recordFailure("P", pkg, run);
      if (run.notFinished) {
        const ids = packageIds.get(pkg);
        recordNotFinished(run.notFinished, ids === undefined ? null : ids.size);
        for (const id of ids ?? []) notRunIds.add(id);
      }
      if (run.withoutReport) {
        const ids = packageIds.get(pkg);
        for (const id of ids ?? []) noReportIds.add(id);
        packagesWithoutReport.add(pkg);
        const howManyText =
          ids === undefined
            ? "the tests of main left unrun could not be counted"
            : `${ids.size} tests of main were left unrun`;
        const [cause, ...rest] = run.problem.split("\n");
        reds.push([`${cause} ${howManyText}`, ...rest].join("\n"));
      } else if (run.problem) reds.push(run.problem);
      reds.push(...run.switchedOff);
      testsP.push(...run.tests);
      for (const f of run.failedFiles) reds.push(`${f.file} did not load: ${f.message}`);
      if (!run.problem && !run.notFinished && run.tests.length === 0)
        reds.push(`${pkg} has no tests at all`);
    });
    const withoutAssertion = testsP.filter(
      (p) => p.status === "failed" && p.message.includes(NO_ASSERTION),
    );
    const failing = testsP.filter(
      (p) => p.status === "failed" && !p.message.includes(NO_ASSERTION),
    );
    const skipped = testsP.filter((p) => !["passed", "failed"].includes(p.status));
    reds.push(
      ...truncate(
        withoutAssertion.map((p) => `Test with no assertion at all (cannot be declared): ${p.id}`),
      ),
    );
    reds.push(...truncate(failing.map((p) => `Fails: ${p.id}\n      ${p.message.split("\n")[0]}`)));
    if (short) reds.push(...missingFromRun(env, failing));
    reds.push(
      ...truncate(
        skipped.map((p) => `Skipped or pending test (${p.status}; cannot be declared): ${p.id}`),
      ),
    );
    report.push(
      `P: ${testsP.length} tests; ${failing.length} fail, ${withoutAssertion.length} with no assertion, ${skipped.length} skipped or pending`,
    );
    let tipIds = new Set(testsP.map((p) => p.id));
    // What the short check did not run is listed, so that a test that disappears is still seen.
    if (short) {
      // As many at a time as any other step: all the packages at once would starve one another.
      const lists = await inParallel(
        tipPackages.map(
          (pkg) => () =>
            listVitest({ tree, pkg, outputFolder: join(tmp, "listas-cabeza"), env: listEnv }),
        ),
        PARALLEL,
      );
      tipIds = new Set(lists.flatMap((list) => [...list.ids]));
      lists.forEach((list) => {
        if (list.notFinished) recordNotFinished(list.notFinished, null);
        if (list.problem) reds.push(list.problem);
        for (const f of list.failedFiles) reds.push(`${f.file} did not load: ${f.message}`);
      });
    }

    // A: main's tests against the PR's code, only what the PR touches.
    phase("A: main's tests against the PR's code");
    for (const removedPackage of removedPackages) {
      for (const filePath of mainFiles.filter(
        (r) => r.startsWith(`${removedPackage}/`) && isTestFile(r),
      )) {
        findings.push({
          kind: "quita",
          key: filePath,
          file: filePath,
          message: `The PR removes package ${removedPackage} and ${filePath} with it`,
        });
      }
    }
    const outputA = join(tmp, "salida-a");
    const runsA = await runPackages("A", jobsA, filesInMain, {
      tree: treeA,
      // That a test has assertions is required by P over the PR's tests; here the behaviour of
      // main's is looked at, and one of main with no assertion (from before the gate) is not this PR's.
      requireAssertions: false,
      outputFolder: outputA,
    });
    const failingA = [];
    const skippedA = [];
    runsA.forEach((run, i) => {
      recordFailure("A", jobsA[i].pkg, run);
      if (run.notFinished) {
        // What did not run are the tests of main this step had to run.
        const { pkg, files } = jobsA[i];
        const ids = packageIds.get(pkg);
        const notRun =
          ids === undefined
            ? null
            : [...ids].filter(
                (id) => files.length === 0 || files.some((a) => id.startsWith(`${pkg}/${a} :: `)),
              ).length;
        recordNotFinished(run.notFinished, notRun);
      }
      if (run.problem) reds.push(run.problem);
      reds.push(...run.switchedOff);
      const brokenFiles = new Set(run.failedFiles.map((f) => f.file));
      for (const f of run.failedFiles) {
        findings.push({
          kind: "cambia-conducta-archivo",
          key: f.file,
          file: f.file,
          message: `Main's test ${f.file} no longer loads, or one of its hooks fails, with the PR's code: ${f.message.split("\n")[0]}`,
        });
      }
      for (const p of run.tests) {
        if (p.status === "failed") failingA.push(p);
        // What was skipped because its file failed is already said above (and is declared by file).
        else if (p.status !== "passed" && !brokenFiles.has(p.file)) skippedA.push(p);
      }
    });
    if (short)
      reds.push(...missingFromRun(env, [...failingA, ...runsA.flatMap((r) => r.failedFiles)]));
    findings.push(
      ...findingsByFile(
        failingA,
        "cambia-conducta",
        "cambia-conducta-archivo",
        "A test of main fails with the PR's code",
      ),
    );
    // A test of main that is skipped with the PR's code stopped checking something: it is declared as
    // a change of behaviour (the PR's own, in P, can never be skipped).
    findings.push(
      ...findingsByFile(
        skippedA,
        "cambia-conducta",
        "cambia-conducta-archivo",
        "A test of main is skipped with the PR's code",
      ),
    );
    report.push(
      `A: ${jobsA.length} packages (${jobsA.filter((t) => t.files.length === 0).length} whole); ` +
        `${runsA.reduce((n, c) => n + c.tests.length, 0)} tests of main; ${failingA.length} fail with the PR's code`,
    );

    // No test of main disappears.
    phase("No test of main disappears");
    const missingOnes = [];
    for (const id of mainIds) {
      if (notRunIds.has(id) || noReportIds.has(id)) continue;
      const separatorAt = id.indexOf(" :: ");
      const file = id.slice(0, separatorAt);
      const name = id.slice(separatorAt + 4);
      const newId = `${renameMap.get(file) ?? file} :: ${name}`;
      if (!tipIds.has(newId)) missingOnes.push({ id, file, name, message: "" });
    }
    findings.push(
      ...findingsByFile(missingOnes, "quita", "quita-archivo", "A test of main disappears"),
    );
    report.push(
      `Tests of main: ${mainIds.size}; ${missingOnes.length} disappear` +
        (notRunIds.size > 0
          ? `; ${notRunIds.size} not run because their package did not finish`
          : "") +
        (noReportIds.size > 0
          ? `; ${noReportIds.size} not run because their vitest left no report`
          : ""),
    );

    // node:test
    phase("node:test");
    const {
      tests: nodeTestsP,
      problems: nodeProblemsP,
      files: nodeFilesP,
    } = await runNodeFiles("node-P", {
      tree,
      files: nodeP,
      outputFolder: join(tmp, "salida-node-p"),
    });
    recordNodeFailures("P", nodeFilesP);
    reds.push(...nodeProblemsP);
    for (const p of nodeTestsP) {
      if (p.status === "failed") reds.push(`Fails (node:test): ${p.id}`);
      else if (p.status !== "passed")
        reds.push(`Skipped or pending node:test test (cannot be declared): ${p.id}`);
    }
    const nodeTipIds = new Set(nodeTestsP.map((p) => p.id));
    // The node:test tests main has in the files the PR changes.
    const nodeMainIds = new Set();
    if (changedNodeTests.size > 0) {
      const {
        tests: nodeTestsA,
        problems,
        files: nodeFilesA,
      } = await runNodeFiles("node-A", {
        tree: treeA,
        files: [...changedNodeTests].filter((r) => existsSync(join(treeA, r))),
        outputFolder: join(tmp, "salida-node-a"),
      });
      recordNodeFailures("A", nodeFilesA);
      reds.push(...problems);
      for (const p of nodeTestsA) nodeMainIds.add(p.id);
      findings.push(
        ...findingsByFile(
          nodeTestsA.filter((p) => p.status === "failed"),
          "cambia-conducta",
          "cambia-conducta-archivo",
          "A test of main (node:test) fails with the PR's code",
        ),
      );
      const missingNode = nodeTestsA.filter((p) => {
        const newOne = `${renameMap.get(p.file) ?? p.file} :: ${p.name}`;
        return !nodeTipIds.has(newOne);
      });
      findings.push(
        ...findingsByFile(
          missingNode,
          "quita",
          "quita-archivo",
          "A test of main (node:test) disappears",
        ),
      );
    }
    report.push(`node:test: ${nodeTestsP.length} tests of the PR`);

    if (!split.isPart) {
      // End-to-end tests
      phase("End-to-end tests (list, without running them)");
      const mainWalks = await listWalks(treeA, env);
      const tipWalks = await listWalks(tree, env);
      if (tipWalks.problem) reds.push(tipWalks.problem);
      // Main's end-to-end tests that can no longer even be listed with the PR's code are a change of
      // behaviour of all of them (declared with the folder). The comparison below does not depend on
      // that: it uses the list from pure main, so declaring the folder does not hide a removed one.
      if (mainWalks.problem) {
        findings.push({
          kind: "cambia-conducta-archivo",
          key: "apps/web/e2e",
          file: "apps/web/e2e",
          message: `Main's end-to-end tests cannot be listed with the PR's code: ${mainWalks.problem.split("\n").slice(0, 2).join(" ")}`,
        });
      }
      if (walksOnMain.problem === null && walksOnMain.ids !== null) {
        // If the PR no longer has anything to list them with (it removed the configuration and the
        // tests), it is not that there is nothing to compare: they all disappear.
        const walkIds = tipWalks.ids ?? new Set();
        const missingWalks = [...walksOnMain.ids]
          .filter((id) => {
            const separatorAt = id.indexOf(" :: ");
            const file = id.slice(0, separatorAt);
            return !walkIds.has(`${renameMap.get(file) ?? file} :: ${id.slice(separatorAt + 4)}`);
          })
          .map((id) => ({
            id,
            file: id.slice(0, id.indexOf(" :: ")),
            name: id.slice(id.indexOf(" :: ") + 4),
            message: "",
          }));
        findings.push(
          ...findingsByFile(
            missingWalks,
            "quita",
            "quita-archivo",
            "An end-to-end test of main disappears",
          ),
        );
        report.push(`End-to-end tests: ${walksOnMain.ids.size} on main, ${walkIds.size} in the PR`);
      }
    }

    // C: the new or changed tests against main's code. From here come the figures "N of M fail with
    // main" and the tests that also pass without the change (K1, ADR 0139): since the result depends
    // on this, not being able to run or read them is red.
    phase("C: the new or changed tests against main's code");
    const fromPr = new Map();
    const filesC = new Map();
    const nodeC = [];
    let walksNotChecked = 0;
    // Test files of the PR that are not of a package with vitest nor node:test ones of `scripts/` or
    // `deploy/` (for example, `deploy/server/…`): the gate runs them in no step, and the summary says
    // so instead of counting them as if they did not exist.
    const notRun = [];
    for (const c of changes) {
      if (c.status === "D" || !isTestFile(c.filePath)) continue;
      if (isWalk(c.filePath)) {
        walksNotChecked += 1;
        continue;
      }
      if (isNodeTest(c.filePath)) {
        fromPr.set(c.filePath, c);
        nodeC.push(c.filePath);
        continue;
      }
      const pkg = packageOf(c.filePath, tipPackages);
      if (pkg === null) {
        notRun.push(c.filePath);
        continue;
      }
      fromPr.set(c.filePath, c);
      const list = filesC.get(pkg) ?? [];
      list.push(c.filePath.slice(pkg.length + 1));
      filesC.set(pkg, list);
    }
    // Of a package main does not have (not one file in its folder) there is no code of main to run
    // its tests against: it is said and not run here; they already ran in P. Nor are they in tree C.
    // One main does have and whose package.json cannot be read is red: it is not the same as not
    // existing.
    const notOnMain = [];
    const filesNotOnMain = new Map();
    for (const pkg of [...filesC.keys()]) {
      if (newPackages.has(pkg)) {
        notOnMain.push(pkg);
        filesNotOnMain.set(
          pkg,
          (filesC.get(pkg) ?? []).map((a) => `${pkg}/${a}`),
        );
        filesC.delete(pkg);
        continue;
      }
      try {
        JSON.parse(readFileSync(join(treeC, pkg, "package.json"), "utf8"));
      } catch (error) {
        reds.push(
          `C: ${pkg} exists on main and its package.json cannot be read there: ${error.message}`,
        );
        filesC.delete(pkg);
      }
    }
    for (const pkg of notOnMain) {
      report.push(
        `C: ${pkg} does not exist on main, so there is no code of main to run its tests against ` +
          "(they run in P, with the gate's rules)",
      );
    }
    // That they run in P is checked, not assumed: the vitest configuration of a new package is not
    // declared (`estatica.mjs`), and with an `exclude` or an `include` it would leave a test of the PR
    // out without anything saying so. P's report is looked at, not the text of the configuration. A
    // package that did not finish in P or whose run had a problem is already red for that.
    for (const pkg of notOnMain) {
      const runP = runOfP.get(pkg);
      if (runP === undefined || runP.problem || runP.notFinished) continue;
      const ran = new Set([
        ...runP.tests.map((p) => p.file),
        ...runP.failedFiles.map((f) => f.file),
      ]);
      for (const file of filesNotOnMain.get(pkg) ?? []) {
        if (!ran.has(file)) {
          reds.push(
            `${file} is a test of the PR in a package main does not have and it did not run in P ` +
              "(does the package's vitest configuration leave it out?; cannot be declared)",
          );
        }
      }
    }
    if (fromPr.size > 0) {
      // A run with main that hangs or ends badly without saying what failed is what the test of a fix
      // for a hang or for an uncaught error does: there is no knowing which pass, so it is declared by
      // file, with its reason. Not being able to read anything, on the other hand, is not declared.
      const unknownFiles = new Set();
      const markUnknown = (file, reason) => {
        unknownFiles.add(file);
        findings.push({
          kind: "igual-con-main-archivo",
          key: file,
          file,
          message: `It could not be known which tests of ${file} pass with main's code: ${reason}`,
        });
      };
      // A test of a package main has that names something of the test side of a package main does not
      // have fails in C because that did not reach the tree, not because of main's code: it does not
      // count as failing with main, and the PR gives its reason (ADR 0179). It is not run.
      const unjudged = testsNotJudged({
        tree: headDir,
        tests: [
          ...[...filesC].flatMap(([p, testPaths]) => testPaths.map((a) => `${p}/${a}`)),
          ...nodeC,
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
      for (const [file, reason] of unjudged.tests) markUnknown(file, reason);
      for (const { file, reason } of unjudged.supports) {
        findings.push({
          kind: "igual-con-main-archivo",
          key: file,
          file,
          message: reason,
        });
      }
      for (const [pkg, files] of [...filesC]) {
        const remaining = files.filter((a) => !unjudged.tests.has(`${pkg}/${a}`));
        if (remaining.length === 0) filesC.delete(pkg);
        else filesC.set(pkg, remaining);
      }
      const nodeToJudge = nodeC.filter((a) => !unjudged.tests.has(a));
      const outputC = join(tmp, "salida-c");
      const jobsC = [...filesC];
      const runsC = await runPackages(
        "C",
        jobsC.map(([pkg, files]) => ({ pkg, files })),
        filesInHead,
        { tree: treeC, withLocation: true, outputFolder: outputC },
      );
      const flaggedOnes = [];
      const check = ({ file, tests, onMain }) => {
        const change = fromPr.get(file);
        const isTouched =
          change.status === "A"
            ? () => true
            : touchedLines({
                cwd: tree,
                main,
                tip,
                filePath: file,
                previousPath: change.previousPath,
              });
        flaggedOnes.push(...passWithMain({ tests, onMain, isTouched }));
      };
      // The name a test had on main: its file may have moved.
      const idOnMain = (p) => `${fromPr.get(p.file)?.previousPath ?? p.file} :: ${p.name}`;
      let notPassing = 0;
      let notLoading = 0;
      // The node:test ones are counted by what ran in P: a file that does not load with main's code
      // leaves a single failure, the file's, and not its tests.
      const nodeTestsOfFile = (file) => nodeTestsP.filter((p) => p.file === file);
      const totalNode = nodeC.reduce((sum, file) => sum + nodeTestsOfFile(file).length, 0);
      runsC.forEach((run, i) => {
        const [pkg, files] = jobsC[i];
        // Here a test failing with main's code is the expected thing: it is not a failure to save.
        recordFailure("C", pkg, run, { failuresCount: false });
        if (run.notFinished || run.unexplained) {
          const reason = run.notFinished
            ? notFinishedReason(pkg, [run.notFinished])
            : run.problem.split("\n")[0];
          notices.push(...(run.notFinished?.notices ?? []));
          for (const a of files) markUnknown(`${pkg}/${a}`, reason);
          return;
        }
        if (run.problem) {
          reds.push(`It could not be checked which tests pass with main's code: ${run.problem}`);
          return;
        }
        const brokenSet = new Set(run.failedFiles.map((f) => f.file));
        for (const file of files.map((a) => `${pkg}/${a}`)) {
          const tests = run.tests.filter((p) => p.file === file);
          if (brokenSet.has(file)) {
            notLoading += testsP.filter((p) => p.file === file).length;
          } else if (tests.length === 0) {
            reds.push(
              `${file}: running it against main's code left neither a test nor a failure: it could not be checked`,
            );
          }
          notPassing += tests.filter((p) => p.status === "failed").length;
          check({ file, tests, onMain: (p) => mainIds.has(idOnMain(p)) });
        }
      });
      if (nodeToJudge.length > 0) {
        const {
          tests,
          problems,
          incomplete,
          files: nodeFilesC,
        } = await runNodeFiles("node-C", {
          tree: treeC,
          files: nodeToJudge,
          withLines: true,
          outputFolder: join(tmp, "salida-node-c"),
        });
        // As in vitest: here a test failing with main's code is the expected thing.
        recordNodeFailures("C", nodeFilesC, { failuresCount: false });
        for (const { file, problem } of incomplete) {
          markUnknown(file, problem.split("\n")[0]);
        }
        const declarable = new Set(incomplete.map((i) => i.problem));
        reds.push(
          ...problems
            .filter((p) => !declarable.has(p))
            .map((p) => `It could not be checked which tests pass with main's code: ${p}`),
        );
        for (const file of nodeToJudge) {
          if (incomplete.some((i) => i.file === file)) continue;
          const inC = tests.filter((p) => p.file === file);
          const namesP = new Set(nodeTestsOfFile(file).map((p) => p.name));
          // It did not load: with main's code none of the tests that ran in P ran (node leaves in
          // their place a failure with the file's name). It counts its own, not that one.
          if (namesP.size > 0 && !inC.some((p) => namesP.has(p.name))) {
            notLoading += namesP.size;
            continue;
          }
          notPassing += inC.filter((p) => p.status === "failed").length;
          check({ file, tests: inC, onMain: (p) => nodeMainIds.has(idOnMain(p)) });
        }
      }
      for (const file of [...filesNotOnMain.values()].flat())
        notLoading += testsP.filter((p) => p.file === file).length;
      findings.push(
        ...findingsByFile(
          flaggedOnes.map((p) => {
            const where = `${p.file}:${p.line} (${p.reason})`;
            return { ...p, message: where, where };
          }),
          "igual-con-main",
          "igual-con-main-archivo",
          "A new or changed test also passes with main's code",
        ),
      );
      const totalM = testsP.filter((p) => fromPr.has(p.file)).length + totalNode;
      const unknownTests = [...testsP, ...nodeTestsP].filter((p) =>
        unknownFiles.has(p.file),
      ).length;
      report.push(
        `Figures (the gate computes them; do not write them in the PR): ${totalM} tests in new or changed files; ` +
          `with main's code ${notPassing + notLoading} fail (${notLoading} because their file does not load or their package is not on main, ${notPassing} on an assertion); ` +
          `for ${unknownTests} it could not be known (they are declared by file); ` +
          `new or changed ones that also pass: ${flaggedOnes.length}`,
      );
    } else {
      report.push(
        notRun.length === 0
          ? "Figures: the PR neither adds nor changes vitest or node:test test files."
          : "Figures: the PR neither adds nor changes test files the gate runs.",
      );
    }
    if (notRun.length > 0) {
      report.push(
        `New or changed test files the gate does not run (neither against main's code nor under load): ${notRun.length}: ${notRun.slice(0, 10).join(", ")}${notRun.length > 10 ? ", …" : ""}`,
      );
    }
    if (walksNotChecked > 0) {
      report.push(
        `New or changed end-to-end tests that were not run against main's code: ${walksNotChecked} file(s)`,
      );
    }

    // The new or changed test files run once more, alone and with the machine loaded (K2, ADR 0139).
    // It goes at the end: the load cannot alter the previous steps.
    phase("The new or changed tests with the machine loaded");
    // The last run is the one of the PR's files: whatever is left after it is theirs (K3).
    const leftovers = split.isJoin
      ? { finish: async () => joinLeftovers(split.fromEachPart("leftovers")) }
      : await watchLeftovers({
          tree,
          env,
          withDatabase: declaresPg(base, mainFiles),
          roots: [tree, tmp],
        });
    const underLoad = await runUnderLoad({
      tree,
      env,
      split,
      runPackages: (jobs, vitestOptions) =>
        runPackages("load", jobs, filesInHead, { times: TIMES_UNDER_LOAD, ...vitestOptions }),
      runNodeFiles: (nodeOptions) =>
        runNodeFiles("node-load", { times: TIMES_UNDER_LOAD, ...nodeOptions }),
      files: [...fromPr.keys()],
      packages: tipPackages,
      // A package that did not finish in P or could not be run is already red: under load its limit
      // is not waited for again. A part only knows what it ran itself, and every part has to see the
      // same units to hand them out the same way, so there it is not looked at: whoever joins is the
      // one that leaves those packages out.
      alreadyRed: new Set(
        split.isPart
          ? []
          : tipPackages.filter((p) => runOfP.get(p)?.notFinished || runOfP.get(p)?.problem),
      ),
      earlierTests: [...testsP, ...nodeTestsP],
      outputFolder: join(tmp, "salida-carga"),
      recordNotFinished,
      recordFailure,
      recordNodeFailures,
      ran: ranUnderLoad,
    });
    reds.push(...underLoad.reds);
    findings.push(...underLoad.findings);
    report.push(underLoad.report);
    if (walksNotChecked > 0) {
      report.push(
        `End-to-end tests that were not run with the machine loaded: ${walksNotChecked} file(s)`,
      );
    }

    phase("No leftovers");
    const leftBehind = await leftovers.finish();
    // A part has already left what it ran; whoever joins the parts judges it.
    if (split.isPart) {
      split.leave("leftovers", leftBehind);
      phase("Part finished: its results are judged when the parts are joined");
      return 0;
    }
    reds.push(...leftBehind.reds);
    findings.push(...leftBehind.findings);
    report.push(leftBehind.report);

    // Of a package that did not finish there is no knowing which tests disappear or change behaviour:
    // what the PR declared about it is not "unused" because of that (the result is already red for the package).
    for (const declaration of declarations) {
      const markUnknown = [...unfinished.keys(), ...packagesWithoutReport];
      if (markUnknown.some((pkg) => declaration.key.startsWith(`${pkg}/`))) {
        declaration.used = true;
      }
    }
    if (unfinished.size > 0) report.push(`Packages that did not finish: ${unfinished.size}`);
    for (const d of useUnderLoadOnes(declarations, ranUnderLoad)) {
      report.push(
        `Load declaration that holds even though the test passes this time: ${d.kind}: ${d.key}`,
      );
    }
    const {
      reds: undeclared,
      declared,
      unused,
    } = crossCheck(findings, declarations, short ? { notes: POSSIBLE_BUG } : {});
    const reasons = [...notFinishedReasons(), ...reds, ...undeclared, ...unused];
    // What failed is saved only if the result is red, and before removing the temporary folder.
    if (reasons.length > 0 && failures.length > 0) reasons.push(saveFailures(failures, options));
    return close(reasons, declared, notices, report, start, short);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Runs the PR's test files, vitest's and node:test's, once more while one process per core keeps the
 * machine busy. What fails like this and used to pass depends on the load and is declared. Not having
 * been able to load the machine, run or read is red and is not declared.
 */
async function runUnderLoad({
  tree,
  env,
  split,
  runPackages,
  runNodeFiles,
  files,
  packages,
  alreadyRed,
  earlierTests,
  outputFolder,
  recordNotFinished,
  recordFailure,
  recordNodeFailures,
  ran,
}) {
  const reds = [];
  const findings = [];
  const nodeOnes = files.filter(isNodeTest);
  const byPackage = new Map();
  for (const filePath of files.filter((r) => !isNodeTest(r))) {
    const pkg = packageOf(filePath, packages);
    if (pkg === null || alreadyRed.has(pkg)) continue;
    byPackage.set(pkg, [...(byPackage.get(pkg) ?? []), filePath.slice(pkg.length + 1)]);
  }
  const covered = [
    ...[...byPackage].flatMap(([pkg, list]) => list.map((a) => `${pkg}/${a}`)),
    ...nodeOnes,
  ];
  if (covered.length === 0) {
    return {
      reds,
      findings,
      report: "Under load: the PR neither adds nor changes test files to run",
    };
  }
  // Each machine that runs a share of these files loads itself. Whoever joins the parts loads
  // nothing: it reads how each one did, and one that could not is as red as if it were this one.
  let load = null;
  let machines;
  if (split.isJoin) {
    machines = split.fromEachPart("machine");
  } else {
    try {
      load = await startLoad({ env });
      cleanups.push(load.stopLoad);
      machines = [{ howMany: load.howMany, error: null }];
    } catch (error) {
      machines = [{ howMany: 0, error: error.message }];
    }
  }
  const notLoaded = machines.filter((m) => m.error !== null);
  if (notLoaded.length > 0) {
    if (split.isPart) split.leave("machine", machines[0]);
    for (const reason of new Set(notLoaded.map((m) => m.error))) {
      reds.push(`Could not load the machine, so nothing was tested under load: ${reason}`);
    }
    return { reds, findings, report: "Under load: did not run" };
  }
  const couldNot = (reason) => reds.push(`Could not run with the machine loaded: ${reason}`);
  const failing = [];
  const notLoading = [];
  const judge = (file, runs, brokenFile) => {
    const before = earlierTests.filter((p) => p.file === file);
    const after = runs.filter((p) => p.file === file);
    if (brokenFile !== undefined) {
      notLoading.push({ file, message: brokenFile });
      ran.files.add(file);
      for (const p of before) ran.tests.add(p.id);
      return;
    }
    const nowIds = new Set(after.map((p) => p.id));
    const missingOnes = before.filter((p) => !nowIds.has(p.id));
    if (after.length === 0 || missingOnes.length > 0) {
      couldNot(
        after.length === 0
          ? `${file} left neither a test nor a failure`
          : `in ${file} ${missingOnes.length} tests that did run without load are missing (the first: ${missingOnes[0].name})`,
      );
      return;
    }
    ran.files.add(file);
    const passedBefore = new Set(before.filter((p) => p.status === "passed").map((p) => p.id));
    for (const p of after) {
      ran.tests.add(p.id);
      // What already failed without load is said above.
      if (p.status !== "passed" && passedBefore.has(p.id)) failing.push(p);
    }
  };
  try {
    const jobs = [...byPackage];
    const runs = await runPackages(
      jobs.map(([pkg, list]) => ({ pkg, files: list })),
      { tree, outputFolder },
    );
    runs.forEach((run, i) => {
      const [pkg, list] = jobs[i];
      recordFailure("load", pkg, run);
      if (run.notFinished) {
        recordNotFinished(run.notFinished, null);
        return;
      }
      if (run.problem) {
        couldNot(run.problem);
        return;
      }
      reds.push(...run.switchedOff);
      for (const file of list.map((a) => `${pkg}/${a}`)) {
        const brokenFile = run.failedFiles.find((f) => f.file === file);
        judge(file, run.tests, brokenFile?.message);
      }
    });
    if (nodeOnes.length > 0) {
      const {
        tests,
        problems,
        incomplete,
        files: nodeFiles,
      } = await runNodeFiles({
        tree,
        files: nodeOnes,
        outputFolder: join(outputFolder, "node"),
      });
      recordNodeFailures("load", nodeFiles);
      for (const problem of problems) couldNot(problem);
      const unreadFiles = new Set(incomplete.map((i) => i.file));
      for (const file of nodeOnes) {
        if (!unreadFiles.has(file)) judge(file, tests, undefined);
      }
    }
    // A load process that died halfway leaves the machine less loaded than stated.
    if (load !== null) machines[0].died = !load.intact();
    if (machines.some((m) => m.died)) {
      reds.push("The load was not kept up to the end: a load process died before");
    }
    if (split.isPart) split.leave("machine", machines[0]);
  } finally {
    load?.stopLoad();
  }
  findings.push(
    ...findingsByFile(
      failing,
      "falla-con-carga",
      "falla-con-carga-archivo",
      "A new or changed test fails with the machine loaded",
    ),
    ...notLoading.map(({ file, message }) => ({
      kind: "falla-con-carga-archivo",
      key: file,
      file,
      message: `With the machine loaded ${file} does not load, or one of its hooks fails: ${message.split("\n")[0]}`,
    })),
  );
  return {
    reds,
    findings,
    report: `Under load (${[...new Set(machines.map((m) => m.howMany))].join(" or ")} processes): ${ran.files.size} of ${covered.length} files run; ${failing.length} tests fail only like this`,
  };
}

function close(reds, declared, notices, report, start, short) {
  console.log(`\n== ${short ? "Short check" : "Test gate"} summary ==`);
  for (const line of report) console.log(`  ${line}`);
  for (const notice of notices) console.log(`  Notice: ${notice}`);
  if (declared.length > 0) {
    console.log(
      `  DECLARES ${declared.length} change(s) on purpose (whoever reviews has to read their reasons):`,
    );
    for (const { finding, declaration } of declared) {
      console.log(`    - ${declaration.kind}: ${finding.key} | ${declaration.rationale}`);
    }
  }
  console.log(`  Time: ${Math.round((Date.now() - start) / 1000)} s`);
  if (reds.length > 0) {
    console.log(
      `\n${short ? "To settle before you push" : "Reasons for the red"} (${reds.length}):`,
    );
    for (const red of reds) console.log(`  * ${red}`);
  }
  if (short) {
    console.log(`\n${NOT_LOOKED_AT}`);
    console.log(
      reds.length === 0
        ? "SHORT CHECK RESULT: NOTHING TO SETTLE IN WHAT IT LOOKED AT (this is not the gate's result)"
        : "SHORT CHECK RESULT: NOT READY TO PUSH (this is not the gate's result)",
    );
  } else {
    console.log(reds.length === 0 ? "GATE RESULT: GREEN" : "GATE RESULT: RED");
  }
  return reds.length === 0 ? 0 : 1;
}

execute().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`The gate could not run: ${error instanceof Error ? error.stack : error}`);
    process.exit(2);
  },
);

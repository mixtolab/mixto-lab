#!/usr/bin/env node
// Says, before a pull request is opened, three things the test gate says in the CI:
//   * what the text of the change asks to declare, or cannot carry (ADR 0119 and 0139),
//   * which new or changed tests also pass with the code of main (phase C, ADR 0139), and
//   * which tests of main fail with the code of the branch (phase A, ADR 0119).
// The rules are the gate's own (`compuerta/estatica.mjs`, `compuerta/igual-con-main.mjs` and
// `compuerta/cambia-conducta.mjs`); this only runs those phases, side by side, on temporary trees of
// its own. What it does not look at is said at the end of each run.
//
//   node scripts/check-against-main.mjs [<base>] [--body <file with the description>]
//
// It compares HEAD with where it leaves `<base>` (by default `origin/main`; for a stacked pull
// request, the branch below). Exits with 0 if nothing is left to declare, with 1 if something is, or
// could not be run, and with 2 if it could not start.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { parseArgs } from "node:util";
import {
  commitGit,
  copyTree,
  initGit,
  installDependencies,
  overlayTestSide,
} from "./compuerta/arboles.mjs";
import {
  behaviourFindings,
  nodeBehaviourFindings,
  readRunsOfMain,
  testsOfMain,
} from "./compuerta/cambia-conducta.mjs";
import { testSpan } from "./compuerta/codigo.mjs";
import { crossCheck, readDeclarations } from "./compuerta/declaracion.mjs";
import {
  inParallel,
  killAll,
  listVitest,
  PARALLEL,
  packageGraph,
  packagesWithVitest,
  runVitest,
} from "./compuerta/ejecutar.mjs";
import { textRules, withoutComments } from "./compuerta/estatica.mjs";
import {
  addedLines,
  changes as changesOf,
  dirty,
  extract,
  files as filesOf,
  git,
  resolve,
  show,
} from "./compuerta/git.mjs";
import {
  flaggedFindings,
  flaggedInFile,
  idOnMain,
  leaveOutNewPackages,
  leaveOutNotJudged,
  readNodeRun,
  readPackageRun,
  testsForMain,
  unknownFinding,
} from "./compuerta/igual-con-main.mjs";
import { isTestFile, isTestSide, isWalk, packagesNotOnMain } from "./compuerta/lado-de-pruebas.mjs";
import { runNode } from "./compuerta/nodetest.mjs";
import { checkServices, LIST_VARIABLE, SERVICIOS } from "./compuerta/servicios.mjs";

/** A reason the command could not even start: it is said without a stack. */
class CannotStart extends Error {}

/** The rest of the gate: said at the end of every run, so that nobody takes this for all of it. */
const NOT_LOOKED_AT = [
  "tests that disappear (`quita`), also those of a test file or a package you removed",
  "end-to-end tests: which of the base's can still be listed, and which disappear",
  "the base's lint",
  "all your tests with the gate's rules: each with an assertion, none skipped",
  "your tests with the machine loaded, and what they leave behind",
];

/** What the text of the change asks to declare, without running anything. */
const TEXT_KINDS = new Set(["afloja", "supresion", "config", "contra-si-misma", "reloj", "puerto"]);

const cleanups = [];
process.on("exit", () => {
  killAll();
  for (const cleanUp of cleanups) cleanUp();
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

function readOptions(argv) {
  try {
    const { values, positionals } = parseArgs({
      // pnpm passes on the `--` that separates its arguments from those of the script.
      args: argv.filter((a) => a !== "--"),
      options: { body: { type: "string" } },
      allowPositionals: true,
    });
    if (positionals.length > 1) throw new Error("only one base can be given");
    return { base: positionals[0] ?? "origin/main", body: values.body };
  } catch (error) {
    throw new CannotStart(
      `${error.message}\nUsage: node scripts/check-against-main.mjs [<base>] [--body <file>]`,
    );
  }
}

/** The repository, its tip and where it leaves the base. What is not committed is not looked at. */
function readRepository(base) {
  const tree = realpathSync(git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim());
  const tip = resolve(tree, "HEAD");
  const main = git(tree, ["merge-base", base, "HEAD"], { tolerate: true })?.trim();
  if (main === undefined) {
    throw new CannotStart(
      `There is no commit in common with ${base}: bring it with \`git fetch\`, or give another base.`,
    );
  }
  const untracked = git(tree, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter((filePath) => filePath !== "" && isTestSide(filePath));
  if (dirty(tree) || untracked.length > 0) {
    throw new CannotStart(
      `The tree has uncommitted changes${untracked.length > 0 ? ` (${untracked.join(", ")})` : ""}: ` +
        "commit what you want to check.",
    );
  }
  const behind = Number(git(tree, ["rev-list", "--count", `${main}..${resolve(tree, base)}`]));
  return { tree, main, tip, behind };
}

/**
 * The environment of the runs. No service is demanded: what needs one that is not there is skipped,
 * and said, instead of failing and passing for a test that main's code cannot satisfy.
 */
async function withoutUnansweringServices(environment) {
  const env = { ...environment };
  const everyOne = Object.keys(SERVICIOS).join(",");
  const errors = await checkServices({ ...env, [LIST_VARIABLE]: everyOne });
  for (const [name, variables] of Object.entries(SERVICIOS)) {
    if (errors.some((e) => e.startsWith(`Service ${name} does not answer`))) {
      for (const variable of variables) delete env[variable];
    }
  }
  delete env[LIST_VARIABLE];
  return env;
}

/** The variables of the services that are not set. */
function unsetVariables(env) {
  return Object.values(SERVICIOS)
    .flat()
    .filter((variable) => (env[variable] ?? "") === "");
}

/** The variables of the services that are not set and that a failure names. */
function namedByTheFailure(env, message) {
  return unsetVariables(env).filter((variable) => message.includes(variable));
}

const RAN_OUT_OF_TIME = /timed out/i;

/** What is said of a file of which something could not run here. */
function couldNotReallyRun(file, variables) {
  const why = variables.size > 0 ? ` (${[...variables].join(", ")} not set)` : "";
  return (
    `${file}: some of its tests did not really run here, for a service that is not there or ` +
    `for time${why}. The CI may ask to declare one of them.`
  );
}

/** Makes a tree ready to run tests in. */
async function prepare(folder, env) {
  const failure = (await initGit(folder, env)) ?? (await installDependencies(folder, env));
  if (failure !== null) throw new CannotStart(failure);
}

/** The base and the branch side by side, and which tests of each run against the other's code. */
function chooseTests({ tree, main, tip, changes }) {
  const tmp = mkdtempSync(join(tmpdir(), "against-main-"));
  cleanups.push(() => rmSync(tmp, { recursive: true, force: true }));
  const base = join(tmp, "base");
  const headDir = join(tmp, "head");
  for (const folder of [base, headDir]) mkdirSync(folder);
  extract(tree, main, base);
  extract(tree, tip, headDir);

  const tipFiles = filesOf(tree, tip);
  const newPackages = packagesNotOnMain(filesOf(tree, main), tipFiles);
  const mainPackages = packagesWithVitest(base);
  const tipPackages = packagesWithVitest(headDir);
  const ofBase = testsOfMain({
    changes,
    mainPackages,
    tipPackages,
    graphs: [packageGraph(base), packageGraph(headDir)],
  });

  const selected = testsForMain(changes, tipPackages);
  const problems = [];
  const notChecked = [];
  const onlyOnMain = leaveOutNewPackages({
    treeC: base,
    byPackage: selected.byPackage,
    newPackages,
  });
  problems.push(...onlyOnMain.reds);
  for (const pkg of onlyOnMain.filesNotOnMain.keys()) {
    notChecked.push(
      `${pkg} is not in the base: its tests cannot run with that code, here or in the CI.`,
    );
  }
  if (selected.notRun.length > 0) {
    notChecked.push(
      `The gate does not run these, here or in the CI: ${selected.notRun.join(", ")}`,
    );
  }
  if (selected.walks > 0) {
    notChecked.push(
      `${selected.walks} end-to-end file(s): the gate does not run them against main's code.`,
    );
  }
  const judged = leaveOutNotJudged({
    headDir,
    changes,
    byPackage: onlyOnMain.byPackage,
    nodeOnes: selected.nodeOnes,
    newPackages,
    tipFiles,
  });
  const newTests = {
    fromPr: selected.fromPr,
    jobs: [...judged.byPackage],
    nodeOnes: judged.nodeOnes,
    unknown: judged.unknown,
    supportFindings: judged.supportFindings,
    problems,
    notChecked,
  };
  return { tmp, base, headDir, newPackages, mainPackages, newTests, ofBase };
}

/**
 * Prepares the trees that are needed and runs everything, both ways in the same line: no more at
 * once than the gate, which runs one way after the other, so that a test does not fail for being
 * crowded.
 */
async function runBothWays({ tmp, base, headDir, newPackages, mainPackages, newTests, ofBase }) {
  const env = await withoutUnansweringServices(process.env);
  const { fromPr } = newTests;
  const usesBase = newTests.jobs.length > 0 || newTests.nodeOnes.length > 0;
  const usesHead = ofBase.jobs.length > 0 || ofBase.nodeOnes.length > 0;
  // The base's code with your tests (C), and your code with the base's tests (A).
  const treeC = join(tmp, "c");
  const treeA = join(tmp, "a");
  if (usesBase) copyTree(base, treeC);
  if (usesHead) {
    copyTree(headDir, treeA);
    overlayTestSide(treeA, base);
  }
  await Promise.all(
    [...(usesBase ? [treeC] : []), ...(usesHead ? [treeA] : [])].map((t) => prepare(t, env)),
  );

  // Main's names, from pure main: before the PR's tests are put on top.
  const mainIds = new Set();
  const listProblems = [];
  if (usesBase) {
    await inParallel(
      newTests.jobs
        .filter(([pkg]) => mainPackages.includes(pkg))
        .map(([pkg, files]) => ({
          pkg,
          previous: files
            .map((a) => fromPr.get(`${pkg}/${a}`))
            .filter((change) => change.status !== "A")
            .map((change) => (change.previousPath ?? change.filePath).slice(pkg.length + 1)),
        }))
        .filter(({ previous }) => previous.length > 0)
        .map(({ pkg, previous }) => async () => {
          const outputFolder = join(tmp, "lists");
          const list = await listVitest({ tree: treeC, pkg, files: previous, outputFolder, env });
          if (list.notFinished) listProblems.push(`${pkg}: listing main's tests did not finish.`);
          if (list.problem) listProblems.push(list.problem);
          for (const id of list.ids) mainIds.add(id);
        }),
      PARALLEL,
    );
    overlayTestSide(treeC, headDir, newPackages);
    const commitFailure = await commitGit(treeC, env);
    if (commitFailure !== null) throw new CannotStart(commitFailure);
  }

  const groups = [
    ofBase.jobs.map(({ pkg, files }) => () => {
      const outputFolder = join(tmp, "out-a");
      return runVitest({
        tree: treeA,
        pkg,
        files,
        outputFolder,
        env,
        phase: "A",
        requireAssertions: false,
      });
    }),
    newTests.jobs.map(([pkg, files]) => () => {
      const outputFolder = join(tmp, "out-c");
      return runVitest({
        tree: treeC,
        pkg,
        files,
        outputFolder,
        env,
        phase: "C",
        withLocation: true,
      });
    }),
    ofBase.nodeOnes.map((file) => () => runNode({ tree: treeA, files: [file], env })),
    newTests.nodeOnes.map(
      (file) => () => runNode({ tree: treeC, files: [file], env, withLines: true }),
    ),
  ];
  const results = await inParallel(groups.flat(), PARALLEL);
  const [baseRuns, newRuns, baseNode, newNode] = groups.map((group) =>
    results.splice(0, group.length),
  );
  const together = (runs) => ({
    tests: runs.flatMap((r) => r.tests),
    problems: runs.flatMap((r) => r.problems),
    incomplete: runs.flatMap((r) => r.incomplete),
  });
  return {
    env,
    mainIds,
    listProblems,
    baseRuns,
    newRuns,
    baseNode: together(baseNode),
    newNode: together(newNode),
  };
}

/** Lines that open or close a group, or bring something in: changing them changes no datum. */
const CARRIES_NO_DATUM = /^\s*(import\b.*|(describe|suite)\(.*|[\])}]+[;,]?)?\s*$/;

/**
 * The line numbers where several tests of a file come from, if the PR changed something of the file
 * that is inside no test: the data a loop goes through, for example. Neither this nor the gate can
 * tie that to a test.
 */
function loopsOutOfSight({ tree, main, tip, change, tests, flagged }) {
  if (change.status === "A") return [];
  const perLine = new Map();
  for (const t of tests) {
    if (t.line !== null) perLine.set(t.line, [...(perLine.get(t.line) ?? []), t]);
  }
  const lines = show(tree, tip, change.filePath).split("\n");
  const spans = [...perLine.keys()].map((line) => testSpan(lines, line));
  const outside = addedLines(tree, main, tip, change.filePath, change.previousPath).some(
    ({ number, text }) =>
      !CARRIES_NO_DATUM.test(withoutComments(text)) &&
      !spans.some(({ from, until }) => number >= from && number <= until),
  );
  if (!outside) return [];
  const isFlagged = new Set(flagged.map((t) => t.id));
  return [...perLine]
    .filter(([, group]) => group.length > 1)
    .filter(([, group]) => group.some((t) => t.status === "passed" && !isFlagged.has(t.id)))
    .map(([line, group]) => ({ line, howMany: group.length }));
}

/** What your new or changed tests say with the base's code: those that also pass there. */
function judgeNewTests({ tree, main, tip, newTests, run }) {
  const { fromPr, jobs, nodeOnes } = newTests;
  const { env, mainIds, newRuns, baseNode, newNode } = run;
  const findings = [...newTests.supportFindings];
  const problems = [...newTests.problems, ...run.listProblems];
  const notChecked = [...newTests.notChecked];
  /** Files of which something could not be checked: a declaration about them is not left over. */
  const unsure = new Set();
  const markUnknown = (file, reason) => {
    unsure.add(file);
    findings.push(unknownFinding(file, reason));
  };
  for (const [file, reason] of newTests.unknown) markUnknown(file, reason);

  const flaggedOnes = [];
  const loops = [];
  let ran = 0;
  const judge = (file, tests, ids, { alreadySaid = false } = {}) => {
    const change = fromPr.get(file);
    const onMain = (p) => ids.has(idOnMain(fromPr, p));
    const flagged = flaggedInFile({ cwd: tree, main, tip, change, tests, onMain });
    flaggedOnes.push(...flagged);
    ran += tests.length;
    for (const { line, howMany } of loopsOutOfSight({ tree, main, tip, change, tests, flagged })) {
      loops.push(`${file}:${line}: ${howMany} tests built from this line`);
    }
    const lacking = new Set(tests.flatMap((p) => namedByTheFailure(env, p.message ?? "")));
    const didNotRun = tests.some(
      (p) => !["passed", "failed"].includes(p.status) || RAN_OUT_OF_TIME.test(p.message ?? ""),
    );
    if (!alreadySaid && (didNotRun || lacking.size > 0)) {
      unsure.add(file);
      notChecked.push(couldNotReallyRun(file, lacking));
    }
  };

  newRuns.forEach((result, i) => {
    const [pkg, files] = jobs[i];
    const reasonOfUnfinished = () => `${pkg} did not finish in time`;
    const read = readPackageRun({ pkg, files, run: result, reasonOfUnfinished });
    if (read.unknown !== undefined) {
      for (const file of read.unknown) markUnknown(file, read.reason);
    } else if (read.problem !== undefined) {
      problems.push(read.problem);
      for (const file of files) unsure.add(`${pkg}/${file}`);
    } else {
      for (const { file, tests, broken } of read.files) {
        if (broken !== null) {
          unsure.add(file);
          notChecked.push(
            `${file} does not load, or a hook of it fails, with the base's code: the gate takes its ` +
              `tests as failing, and none is looked at on its own (${broken.split("\n")[0]}).`,
          );
        } else if (tests.length === 0) {
          problems.push(`${file}: its run left neither a test nor a failure.`);
        }
        judge(file, tests, mainIds, { alreadySaid: broken !== null });
      }
    }
  });

  // The node:test names main had come from running its files against your code, as the gate does.
  const nodeIds = new Set(baseNode.tests.map((p) => p.id));
  const read = readNodeRun({ files: nodeOnes, run: newNode, namesInPr: () => new Set() });
  for (const { file, reason } of read.unknown) markUnknown(file, reason);
  problems.push(...read.problems);
  for (const { file, tests } of read.files) {
    // A file that does not load leaves one failure with its own name.
    if (tests.length === 1 && tests[0].status === "failed" && tests[0].name.endsWith(file)) {
      unsure.add(file);
      notChecked.push(
        `${file} does not load with the base's code: the gate takes its tests as failing.`,
      );
    }
    judge(file, tests, nodeIds);
  }

  if (loops.length > 0) {
    notChecked.push(
      "You changed something outside every test of these files. If it is what a loop goes through, " +
        `neither this nor the CI ties it to its tests, so look at them:\n      ${loops.join("\n      ")}`,
    );
  }
  findings.push(...flaggedFindings(flaggedOnes));
  return { findings, problems, notChecked, unsure, ran };
}

/** What the base's tests say with your code: those that fail, which change a behaviour. */
function judgeBaseTests({ ofBase, run }) {
  const { env, baseRuns, baseNode } = run;
  // As in the gate, a test file of main that cannot run says so: nothing is known of it.
  const problems = [...baseNode.problems];
  const notChecked = [];
  /** Files and packages of which something could not be known here. */
  const doubtful = new Map();
  const doubt = (file, variables = []) => {
    const known = doubtful.get(file) ?? new Set();
    for (const variable of variables) known.add(variable);
    doubtful.set(file, known);
  };
  const unfinished = [];
  baseRuns.forEach((result, i) => {
    const { pkg } = ofBase.jobs[i];
    if (result.notFinished) problems.push(`${pkg}: the base's tests did not finish in time.`);
    if (result.problem) problems.push(result.problem);
    problems.push(...result.switchedOff);
    if (result.notFinished || result.problem) unfinished.push(pkg);
  });

  /** Leaves out what failed here for a service or for time: it says nothing of your change. */
  const heldUp = (item) => {
    const variables = namedByTheFailure(env, item.message ?? "");
    if (variables.length === 0 && !RAN_OUT_OF_TIME.test(item.message ?? "")) return false;
    doubt(item.file, variables);
    return true;
  };
  const read = readRunsOfMain(baseRuns);
  // Without one of the services there is no telling a test skipped for it from one your change skips.
  const everyServiceIsThere = unsetVariables(env).length === 0;
  if (!everyServiceIsThere) for (const p of read.skipped) doubt(p.file);
  // With more than three in a file one line covers them: their names are said, to write why.
  const named = (p) => ({ ...p, where: p.name });
  const findings = [
    ...behaviourFindings({
      broken: read.broken.filter((f) => !heldUp(f)),
      failing: read.failing.filter((p) => !heldUp(p)).map(named),
      skipped: everyServiceIsThere ? read.skipped.map(named) : [],
    }),
    ...nodeBehaviourFindings(baseNode.tests.map(named)),
  ];
  for (const { file } of baseNode.incomplete) doubt(file);
  for (const [file, variables] of doubtful) {
    notChecked.push(couldNotReallyRun(`${file} of the base`, variables));
  }

  const ranFiles = new Set([
    ...baseRuns.flatMap((r) => [...r.tests, ...r.failedFiles].map((p) => p.file)),
    ...baseNode.tests.map((p) => p.file),
  ]);
  return {
    findings,
    problems,
    notChecked,
    ran: baseRuns.reduce((n, r) => n + r.tests.length, 0) + baseNode.tests.length,
    /** Whether the file ran here: only then a line about it that matches nothing is left over. */
    didRun: (file) => ranFiles.has(file),
    unsure: (file) => doubtful.has(file) || unfinished.some((pkg) => file.startsWith(`${pkg}/`)),
  };
}

function readDescriptionFile(path) {
  if (path === undefined) return "";
  try {
    return readFileSync(resolvePath(path), "utf8");
  } catch (error) {
    throw new CannotStart(`Could not read the description: ${error.message}`);
  }
}

/** Says what is going to run, both ways. */
function announce({ base, main, behind, newFiles, oldFiles, ofBase }) {
  const whole = [...ofBase.whole.keys()].filter((pkg) => ofBase.jobs.some((j) => j.pkg === pkg));
  console.log(
    `Checking the ${newFiles} new or changed test file(s) with the code of ` +
      `${main.slice(0, 7)}, where this branch leaves ${base},`,
  );
  console.log(
    `and, with your code, the base's tests of the ${oldFiles} test file(s) it changes or removes.`,
  );
  for (const pkg of whole) {
    console.log(
      `All the base's tests of ${pkg} run too: the branch changes what they use ` +
        `(${ofBase.whole.get(pkg)[0]}).`,
    );
  }
  if (behind > 0) {
    console.log(
      `${base} has ${behind} commit(s) this branch does not, and the CI compares with it as ` +
        "it is when it checks the pull request.",
    );
  }
}

async function execute() {
  const start = Date.now();
  const options = readOptions(process.argv.slice(2));
  const { tree, main, tip, behind } = readRepository(options.base);
  const description = readDescriptionFile(options.body);
  const { declarations: every, errors } = readDeclarations(description);
  // The other kinds come out of the other phases of the gate: they are not looked at here.
  const declarations = every.filter(
    (d) =>
      TEXT_KINDS.has(d.kind) ||
      d.kind.startsWith("igual-con-main") ||
      d.kind.startsWith("cambia-conducta"),
  );
  const changes = changesOf(tree, main, tip);
  const text = textRules({ cwd: tree, main, tip, changes });
  const newFiles = changes.filter((c) => c.status !== "D" && isTestFile(c.filePath)).length;
  const oldFiles = changes
    .filter((c) => c.status !== "A")
    .map((c) => c.previousPath ?? c.filePath)
    .filter((path) => isTestFile(path) && !isWalk(path)).length;

  const chosen = chooseTests({ tree, main, tip, changes });
  const { newTests, ofBase } = chosen;
  announce({ base: options.base, main, behind, newFiles, oldFiles, ofBase });
  const somethingToRun = [newTests.jobs, newTests.nodeOnes, ofBase.jobs, ofBase.nodeOnes].some(
    (list) => list.length > 0,
  );
  const run = somethingToRun
    ? await runBothWays(chosen)
    : {
        env: {},
        mainIds: new Set(),
        listProblems: [],
        baseRuns: [],
        newRuns: [],
        baseNode: { tests: [], problems: [], incomplete: [] },
        newNode: { tests: [], problems: [], incomplete: [] },
      };
  const withBase = judgeNewTests({ tree, main, tip, newTests, run });
  const withYours = judgeBaseTests({ ofBase, run });
  const findings = [...text.findings, ...withBase.findings, ...withYours.findings];
  const problems = [...new Set([...withBase.problems, ...withYours.problems])];
  const notChecked = [...withBase.notChecked, ...withYours.notChecked];

  // What could not be looked at is not evidence that a declaration about it is left over.
  const notRunHere = [];
  for (const declaration of declarations) {
    // The text is always looked at whole.
    if (TEXT_KINDS.has(declaration.kind)) continue;
    const about = declaration.key.split(" :: ")[0];
    if (declaration.kind.startsWith("igual-con-main")) {
      if (withBase.unsure.has(about)) declaration.used = true;
    } else if (withYours.unsure(about)) {
      declaration.used = true;
    } else if (!withYours.didRun(about)) {
      declaration.used = true;
      notRunHere.push(`${declaration.kind}: ${declaration.key}`);
    }
  }
  if (notRunHere.length > 0) {
    notChecked.push(
      "This did not run what these lines are about, so it does not say whether they hold:" +
        `\n      ${notRunHere.join("\n      ")}`,
    );
  }
  const { reds, declared, unused } = crossCheck(findings, declarations);
  const toSettle = [...errors, ...text.reds, ...reds, ...unused];

  if (toSettle.length > 0) {
    console.log(`\nTo settle before opening the pull request (${toSettle.length}):`);
    for (const line of toSettle) console.log(`  * ${line}`);
    const open = findings
      .filter((finding) => !declared.some((d) => d.finding === finding))
      .map((finding) => finding.kind);
    if (open.some((kind) => kind.startsWith("igual-con-main"))) {
      console.log(
        "\nA test that passes without your change proves nothing of it: make it ask for what is new. " +
          "Declare only the one that is there to keep what main already did.",
      );
    }
    if (open.some((kind) => kind.startsWith("cambia-conducta"))) {
      console.log(
        "\nA test of the base that fails with your code says that something it did has changed. Write " +
          "why before declaring it: if that cannot be said without hiding something, what is wrong " +
          "is the code.",
      );
    }
  }
  if (problems.length > 0) {
    console.log(`\nCould not be run (${problems.length}):`);
    for (const line of problems) console.log(`  * ${line}`);
  }
  if (notChecked.length > 0) {
    console.log(`\nNot checked (${notChecked.length}):`);
    for (const line of notChecked) console.log(`  * ${line}`);
  }
  console.log("\nThis is not the whole gate. It does not look at:");
  for (const line of NOT_LOOKED_AT) console.log(`  - ${line}`);
  const seconds = Math.round((Date.now() - start) / 1000);
  const already = declared.length > 0 ? `, ${declared.length} already declared` : "";
  const clean = toSettle.length === 0 && problems.length === 0;
  const nothing =
    notChecked.length > 0
      ? "Nothing left to declare in what was checked"
      : "Nothing left to declare";
  console.log(
    `\n${clean ? nothing : "Not ready"}: ${withBase.ran} tests ran with the base's code and ` +
      `${withYours.ran} of the base's with yours${already} (${seconds} s).`,
  );
  return clean ? 0 : 1;
}

execute().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof CannotStart ? error.message : (error?.stack ?? error));
    process.exitCode = 2;
  },
);

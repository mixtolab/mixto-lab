#!/usr/bin/env node
// Says, before a pull request is opened, which new or changed tests also pass with the code of main:
// what phase C of the test gate says in the CI (ADR 0139). The rules are the gate's own
// (`compuerta/igual-con-main.mjs`); this only runs that phase, on its own temporary tree.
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
import { testSpan } from "./compuerta/codigo.mjs";
import { crossCheck, readDeclarations } from "./compuerta/declaracion.mjs";
import {
  inParallel,
  killAll,
  listVitest,
  PARALLEL,
  packagesWithVitest,
  runVitest,
} from "./compuerta/ejecutar.mjs";
import { withoutComments } from "./compuerta/estatica.mjs";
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
import { isTestFile, isTestSide, packagesNotOnMain } from "./compuerta/lado-de-pruebas.mjs";
import { runNode } from "./compuerta/nodetest.mjs";
import { checkServices, LIST_VARIABLE, SERVICIOS } from "./compuerta/servicios.mjs";

/** A reason the command could not even start: it is said without a stack. */
class CannotStart extends Error {}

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

/** The variables of the services that are not set and that a failure names. */
function namedByTheFailure(env, message) {
  return Object.values(SERVICIOS)
    .flat()
    .filter((variable) => (env[variable] ?? "") === "" && message.includes(variable));
}

/** Makes a tree ready to run tests in. */
async function prepare(folder, env) {
  const failure = (await initGit(folder, env)) ?? (await installDependencies(folder, env));
  if (failure !== null) throw new CannotStart(failure);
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

/** Runs phase C and returns what it found: findings to declare and what could not be checked. */
async function lookAtMain({ tree, main, tip, changes, environment }) {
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
  const selected = testsForMain(changes, packagesWithVitest(headDir));
  const { fromPr } = selected;

  const findings = [];
  const problems = [];
  const notChecked = [];
  /** Files of which something could not be checked: a declaration about them is not left over. */
  const unsure = new Set();
  const markUnknown = (file, reason) => {
    unsure.add(file);
    findings.push(unknownFinding(file, reason));
  };

  const treeC = join(tmp, "c");
  copyTree(base, treeC);
  const onlyOnMain = leaveOutNewPackages({ treeC, byPackage: selected.byPackage, newPackages });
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
  for (const [file, reason] of judged.unknown) markUnknown(file, reason);
  findings.push(...judged.supportFindings);

  const jobs = [...judged.byPackage];
  const { nodeOnes } = judged;
  if (jobs.length === 0 && nodeOnes.length === 0) {
    return { findings, problems, notChecked, unsure, ran: 0 };
  }

  const env = await withoutUnansweringServices(environment);
  // The node:test names main had come from running its files against the PR's code, as the gate's
  // phase A does. A new file had none.
  const hadNames = nodeOnes.filter((file) => fromPr.get(file).status !== "A");
  const treeA = join(tmp, "a");
  if (hadNames.length > 0) {
    copyTree(headDir, treeA);
    overlayTestSide(treeA, base);
  }
  await Promise.all([treeC, ...(hadNames.length > 0 ? [treeA] : [])].map((t) => prepare(t, env)));

  // Main's names, from pure main: before the PR's tests are put on top.
  const mainIds = new Set();
  await inParallel(
    jobs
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
        if (list.notFinished) problems.push(`${pkg}: listing main's tests did not finish.`);
        if (list.problem) problems.push(list.problem);
        for (const id of list.ids) mainIds.add(id);
      }),
    PARALLEL,
  );
  overlayTestSide(treeC, headDir, newPackages);
  const commitFailure = await commitGit(treeC, env);
  if (commitFailure !== null) throw new CannotStart(commitFailure);

  // One step after another, as the gate runs them: a test that fails only for being crowded would
  // pass for one that main's code cannot satisfy.
  const runs = await inParallel(
    jobs.map(([pkg, files]) => () => {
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
    PARALLEL,
  );
  const nodeRun = await runNode({ tree: treeC, files: nodeOnes, env, withLines: true });
  const namesRun =
    hadNames.length === 0
      ? { tests: [], problems: [] }
      : await runNode({
          tree: treeA,
          files: hadNames.map((file) => fromPr.get(file).previousPath ?? file),
          env,
        });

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
      (p) => !["passed", "failed"].includes(p.status) || /timed out/i.test(p.message ?? ""),
    );
    if (!alreadySaid && (didNotRun || lacking.size > 0)) {
      unsure.add(file);
      const why = lacking.size > 0 ? ` (${[...lacking].join(", ")} not set)` : "";
      notChecked.push(
        `${file}: some of its tests did not really run here, for a service that is not there or ` +
          `for time${why}. The CI may ask to declare one of them.`,
      );
    }
  };

  runs.forEach((run, i) => {
    const [pkg, files] = jobs[i];
    const reasonOfUnfinished = () => `${pkg} did not finish in time`;
    const read = readPackageRun({ pkg, files, run, reasonOfUnfinished });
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

  // As in the gate, a main test file that cannot run says so: its names are missing.
  problems.push(...namesRun.problems);
  const nodeIds = new Set(namesRun.tests.map((p) => p.id));
  const read = readNodeRun({ files: nodeOnes, run: nodeRun, namesInPr: () => new Set() });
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

async function execute() {
  const start = Date.now();
  const options = readOptions(process.argv.slice(2));
  const { tree, main, tip, behind } = readRepository(options.base);
  let description = "";
  if (options.body !== undefined) {
    try {
      description = readFileSync(resolvePath(options.body), "utf8");
    } catch (error) {
      throw new CannotStart(`Could not read the description: ${error.message}`);
    }
  }
  const { declarations: every, errors } = readDeclarations(description);
  // The other kinds come out of the other phases of the gate: they are not looked at here.
  const declarations = every.filter((d) => d.kind.startsWith("igual-con-main"));
  const changes = changesOf(tree, main, tip);
  const testFiles = changes.filter((c) => c.status !== "D" && isTestFile(c.filePath));

  console.log(
    `Checking the ${testFiles.length} new or changed test file(s) with the code of ` +
      `${main.slice(0, 7)}, where this branch leaves ${options.base}.`,
  );
  if (behind > 0) {
    console.log(
      `${options.base} has ${behind} commit(s) this branch does not, and the CI compares with it as ` +
        "it is when it checks the pull request.",
    );
  }
  const { findings, problems, notChecked, unsure, ran } =
    testFiles.length === 0
      ? { findings: [], problems: [], notChecked: [], unsure: new Set(), ran: 0 }
      : await lookAtMain({ tree, main, tip, changes, environment: process.env });

  // What could not be looked at is not evidence that a declaration about it is left over.
  for (const declaration of declarations) {
    const about = declaration.key.split(" :: ")[0];
    if (unsure.has(about)) declaration.used = true;
  }
  const { reds, declared, unused } = crossCheck(findings, declarations);
  const toSettle = [...errors, ...reds, ...unused];

  if (toSettle.length > 0) {
    console.log(`\nTo settle before opening the pull request (${toSettle.length}):`);
    for (const line of toSettle) console.log(`  * ${line}`);
    if (reds.length > 0) {
      console.log(
        "\nA test that passes without your change proves nothing of it: make it ask for what is new. " +
          "Declare only the one that is there to keep what main already did.",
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
  const seconds = Math.round((Date.now() - start) / 1000);
  const already = declared.length > 0 ? `, ${declared.length} already declared` : "";
  const clean = toSettle.length === 0 && problems.length === 0;
  const nothing =
    notChecked.length > 0
      ? "Nothing left to declare in what was checked"
      : "Nothing left to declare";
  console.log(
    `\n${clean ? nothing : "Not ready"}: ${ran} tests ran with the base's code${already} (${seconds} s).`,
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

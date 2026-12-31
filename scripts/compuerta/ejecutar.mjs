// How the gate runs the testing tools (ADR 0119): with its own flags, not the PR's, with a hard time
// limit that is only a net against a hang, and several packages at a time the way turbo does.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE_ROOTS } from "./lado-de-pruebas.mjs";
import { collectTrace } from "./rastro.mjs";
import { REPORT_VARIABLE } from "./reportero.mjs";

/**
 * A setting that the gate's own tests change through an environment variable (a control's gate does
 * not use it). It is read by name so that it stays in a single place.
 */
export function setting(name, fallback) {
  return process.env[name] ?? fallback;
}

/** The limit per package: generous on purpose, it is a net against a hang and not a test deadline. */
export const PACKAGE_TIME_LIMIT_MS = Number(setting("COMPUERTA_LIMITE_MS", String(15 * 60 * 1000)));

/** The longest that cutting a command waits for its trace to be collected. */
const ON_EXPIRY_TIMEOUT_MS = Number(setting("COMPUERTA_ALVENCER_MS", "30000"));

/** The variable through which a command knows where to report it is hung (only with the seam). */
export const NOTICE_VARIABLE = "COMPUERTA_AVISO";
/** How often it is checked whether the command reported. It is not a deadline: it decides nothing. */
const NOTICE_STEP_MS = 50;

/**
 * The seam of the gate's tests (ADR 0170). A test that hangs a command on purpose cannot wait for a
 * short limit to cut it: that same limit would cut what is not hung on a loaded machine. With
 * `COMPUERTA_CORTE_POR_AVISO=<folder>`, each run and each listing of vitest gets in
 * `COMPUERTA_AVISO` a file of its own inside it, and creating it cuts that command just as its
 * limit would. Without the variable (a control's gate) there is no notice: only the limit. A notice
 * can only cut earlier, and a command that was cut is red or has to be declared.
 */
export function newNotice() {
  const folder = setting("COMPUERTA_CORTE_POR_AVISO", "");
  return folder === "" ? null : join(folder, randomUUID());
}

/**
 * How a command ended that did not leave what it had to: it did not start, a signal killed it or it
 * exited with a code. A shell or a wrapper whose child dies from a signal exits with 128 plus its
 * number and with no signal of its own: it is said, because it is the only trace of the signal.
 */
export function howItEnded({ code, signal, didNotStart }) {
  if (didNotStart !== null) return `it did not start: ${didNotStart}`;
  if (signal !== null) return `it was killed by signal ${signal}, with no exit code`;
  const ofChild = Object.entries(constants.signals).find(([, n]) => n === code - 128)?.[0];
  const hint =
    ofChild === undefined
      ? ""
      : ` (that is how a shell or a wrapper exits when its child dies from ${ofChild})`;
  return `it exited with ${code}, with no signal${hint}`;
}

/** What the gate launched and has not finished yet. */
const aliveOnes = new Set();
/** The folder of the outputs of what is launched; created on first use and removed on exit. */
let outputsFolder = null;
let outputNumber = 0;
/** How much of a command's output is kept to be shown: the end. */
const OUTPUT_LIMIT = 2_000_000;

function outputFile() {
  if (outputsFolder === null) {
    outputsFolder = mkdtempSync(join(tmpdir(), "compuerta-salidas-"));
    // The folder is removed when the process that created it exits, be it the gate or whoever uses `runCommand`.
    process.once("exit", removeOutputs);
  }
  outputNumber += 1;
  return join(outputsFolder, `salida-${outputNumber}.txt`);
}

function removeOutputs() {
  if (outputsFolder !== null) rmSync(outputsFolder, { recursive: true, force: true });
  outputsFolder = null;
}

function readTail(file) {
  const size = statSync(file).size;
  const length = Math.min(size, OUTPUT_LIMIT);
  const chunk = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, chunk, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return chunk.toString("utf8");
}

function killGroup(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // it had already finished
  }
  child.onKill?.();
}

/**
 * Kills what the gate launched that is still running, and removes its outputs. It is for when it is
 * cut (a signal): without this, the tests would keep running alone against a tree the control has
 * already removed. It only touches its own processes that have not finished, so their number cannot
 * have passed to another one.
 */
export function killAll() {
  for (const child of aliveOnes) killGroup(child);
  aliveOnes.clear();
  removeOutputs();
}

/**
 * Runs a command and waits for it to finish. Its output goes to a file and not to a pipe: a pipe
 * stays open as long as any process the command left loose holds it, and waiting for it to close is
 * waiting for that process (with no deadline, if it hung). Here only the command is waited for. The
 * limit kills the process group launched here, and only while the command has not finished:
 * afterwards its group number may belong to another one.
 *
 * If `onExpiry` is passed, when the limit passes it is called BEFORE killing, with `{ pid, output }`
 * (the group number and the end of the output up to then). It returns the trace it left, and the
 * result carries it in `trace`. It is not a wait with no deadline: `onExpiry` has to bound itself. If
 * the command finishes on its own meanwhile, it did not expire: its result counts, the trace is
 * discarded (`onDiscard`) and nothing is killed, because its group number could already be another's.
 *
 * With `notice` (see `newNotice`), the command gets that path in `COMPUERTA_AVISO` and the file
 * appearing expires it just as the limit does; the result says `byNotice`.
 *
 * The result also carries how it ended: `signal` (the one that killed the command, or `null`),
 * `didNotStart` (why it could not be spawned, or `null`) and `pid`, its group number.
 *
 * With `outputAt`, the whole output goes to that file and stays there: it belongs to whoever asked
 * for it, who decides whether to keep it (ADR 0206). Without it, it goes to the outputs folder and
 * is removed as soon as it is read.
 */
export function runCommand(
  commandLine,
  args,
  {
    cwd,
    env,
    limitMs = PACKAGE_TIME_LIMIT_MS,
    onKill,
    onExpiry,
    onDiscard,
    onExpiryTimeoutMs = ON_EXPIRY_TIMEOUT_MS,
    notice = null,
    outputAt = null,
  },
) {
  return new Promise((resolve) => {
    const file = outputAt ?? outputFile();
    const fd = openSync(file, "w");
    let child;
    let expired = false;
    let finished = false;
    let clock = null;
    let watchingNotice = null;
    let byNotice = false;
    let trace = null;
    // While the trace is being collected, a command that finishes on its own does not deliver its
    // result yet: the collection is waited for (it has its deadline) so that the trace left over is
    // discarded before carrying on, and not afterwards.
    let collecting = false;
    let saved = null;
    const stopWaiting = () => {
      clearTimeout(clock);
      clearInterval(watchingNotice);
    };
    const finish = (code, { signal = null, didNotStart = null } = {}) => {
      if (finished) return;
      finished = true;
      stopWaiting();
      aliveOnes.delete(child);
      closeSync(fd);
      let output = "";
      try {
        output = readTail(file);
      } catch {
        // the outputs folder was removed because the gate was cut
      }
      if (outputAt === null) rmSync(file, { force: true });
      const result = {
        code,
        signal,
        didNotStart,
        pid: child?.pid ?? null,
        output: output + (didNotStart ?? ""),
        expired,
        byNotice,
        trace,
        limitMs,
      };
      if (collecting) saved = result;
      else resolve(result);
    };
    try {
      child = spawn(commandLine, args, {
        cwd,
        env: notice === null ? env : { ...env, [NOTICE_VARIABLE]: notice },
        detached: true,
        stdio: ["ignore", fd, fd],
      });
    } catch (error) {
      finish(1, { didNotStart: String(error) });
      return;
    }
    child.onKill = onKill;
    aliveOnes.add(child);
    const expire = async () => {
      // Only once: the limit or the notice cuts it, whichever comes first.
      stopWaiting();
      if (onExpiry !== undefined) {
        let output = "";
        try {
          output = readTail(file);
        } catch {
          // no output to keep
        }
        collecting = true;
        // `onExpiry` bounds itself, but if it hung anyway (a disk that does not answer), the cut does
        // not wait for it more than `onExpiryTimeoutMs`: whatever arrives later is discarded.
        const collection = Promise.resolve()
          .then(() => onExpiry({ pid: child.pid, output }))
          .catch(() => null);
        let deadline = null;
        const noAnswer = Symbol("no answer");
        const result = await Promise.race([
          collection,
          new Promise((resolveDeadline) => {
            deadline = setTimeout(() => resolveDeadline(noAnswer), onExpiryTimeoutMs);
          }),
        ]);
        clearTimeout(deadline);
        collecting = false;
        if (result === noAnswer) {
          collection.then((late) => {
            if (late !== null) onDiscard?.(late);
          });
        } else {
          trace = result;
        }
        // While collecting, it may have finished on its own, or the gate been cut: there is nobody left to kill.
        if (finished) {
          if (trace !== null) onDiscard?.(trace);
          trace = null;
          if (saved !== null) resolve({ ...saved, trace: null });
          return;
        }
      }
      expired = true;
      killGroup(child);
    };
    clock = setTimeout(expire, limitMs);
    if (notice !== null) {
      watchingNotice = setInterval(() => {
        if (!existsSync(notice)) return;
        byNotice = true;
        expire();
      }, NOTICE_STEP_MS);
    }
    child.on("exit", (code, signal) => {
      if (watcher !== null) watcher.finishedOnes += 1;
      if (watcher !== null && !expired) recordGroup(child.pid, [commandLine, ...args].join(" "));
      finish(code ?? 1, { signal });
    });
    child.on("error", (error) => finish(1, { didNotStart: String(error) }));
  });
}

/** Who is watching what is left of each command (K3). One at a time. */
let watcher = null;

/**
 * From here on, each command that finishes leaves a note of the processes still in its group: they
 * are its own, and they are noted at that moment because later the group number could belong to
 * another. `stopLoad()` returns `{ aliveOnes: [{ pid, group, ofFile }], errors, finishedOnes }`;
 * `finishedOnes` counts the commands that finished while being watched: with zero, there was no run
 * to look at.
 */
export function watchGroups() {
  const recorded = { aliveOnes: [], errors: [], finishedOnes: 0 };
  watcher = recorded;
  return {
    stopLoad() {
      if (watcher === recorded) watcher = null;
      return recorded;
    },
  };
}

function recordGroup(group, ofFile) {
  const r = spawnSync(setting("COMPUERTA_PS", "ps"), ["-axww", "-o", "pid=,pgid="], {
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error || r.status !== 0 || r.stdout.trim() === "") {
    watcher.errors.push(`ps did not answer when \`${ofFile}\` finished`);
    return;
  }
  for (const line of r.stdout.split("\n")) {
    const [pid, ownGroup] = line.trim().split(/\s+/).map(Number);
    if (ownGroup === group) watcher.aliveOnes.push({ pid, group, ofFile });
  }
}

/** A list of jobs that runs with a maximum at a time. */
export async function inParallel(jobs, maximum) {
  const results = new Array(jobs.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(maximum, jobs.length) }, async () => {
    while (nextIndex < jobs.length) {
      const mine = nextIndex++;
      results[mine] = await jobs[mine]();
    }
  });
  await Promise.all(workers);
  return results;
}

export const PARALLEL = Number(setting("COMPUERTA_PARALELO", "4"));

function vitestBin(tree) {
  return setting("COMPUERTA_VITEST", join(tree, "node_modules", ".bin", "vitest"));
}

/** The packages of the tree that run vitest: their `scripts.test` names it. */
export function packagesWithVitest(tree) {
  const packages = [];
  for (const root of PACKAGE_ROOTS) {
    const folder = join(tree, root);
    if (!existsSync(folder)) continue;
    for (const name of readDirNames(folder)) {
      const manifest = join(folder, name, "package.json");
      if (!existsSync(manifest)) continue;
      const testScript = JSON.parse(readFileSync(manifest, "utf8")).scripts?.test ?? "";
      if (/\bvitest\b/.test(testScript)) packages.push(`${root}/${name}`);
    }
  }
  return packages.sort();
}

function readDirNames(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** The limit for listing a package's tests without running them. */
const LIST_TIME_LIMIT_MS = 5 * 60 * 1000;

/** What the package's `test` script runs before vitest (for example, generating the connector list). */
export async function previousSteps(tree, pkg, env) {
  const manifest = join(tree, pkg, "package.json");
  const testScript = JSON.parse(readFileSync(manifest, "utf8")).scripts?.test ?? "";
  const prior = testScript
    .split("&&")
    .map((step) => step.trim())
    .filter((step) => step !== "" && !/^vitest\b/.test(step));
  for (const step of prior) {
    const r = await runCommand("sh", ["-c", step], {
      cwd: join(tree, pkg),
      env,
      limitMs: 120_000,
    });
    if (r.code !== 0)
      return `The previous step "${step}" of ${pkg} failed (${howItEnded(r)}):\n${r.output.slice(-1500)}`;
  }
  return null;
}

/** Deletes the file of a trace that was not needed (the command finished on its own while collecting). */
function discardTrace(trace) {
  if (trace?.filePath) rmSync(trace.filePath, { force: true });
}

/** What happens when a package's vitest expires: it saves its trace, before it is killed. */
function onVitestExpiry({ tree, pkg, phase, env, limitMs, command, reportData = null }) {
  return ({ pid, output }) =>
    collectTrace({ runCommand, tree, pkg, phase, command, limitMs, pid, output, env, reportData });
}

/** The result of a package that passed its limit: it has no tests, and it is not one more `problem`. */
function notFinished({ pkg, phase, r }) {
  return {
    pkg,
    phase,
    limitMs: r.limitMs,
    byNotice: r.byNotice,
    trace: r.trace?.filePath ?? null,
    noTraceReason: r.trace === null ? "it was not collected" : (r.trace.reason ?? null),
    notices: r.trace?.notices ?? [],
  };
}

/**
 * A package's vitest finished on its own and with no report: it died or did not start. It says how
 * it ended (with its code and its signal) and saves a trace, with the processes left in its group
 * and what the database said: without that all that showed was its tests as gone. Returns the
 * `problem`, whose first line carries the cause; below go the notices of the collection and the end
 * of the output.
 */
async function withoutReport({ what, tree, pkg, phase, command, env, reportData = null, r }) {
  const end = howItEnded(r);
  const trace = await collectTrace({
    runCommand,
    tree,
    pkg,
    phase,
    command,
    end,
    pid: r.pid,
    output: r.output,
    env,
    reportData,
  });
  const where = trace.filePath ? `trace: ${trace.filePath}` : `no trace (${trace.reason})`;
  return [`${pkg}: ${what} (${end}; ${where}):`, ...trace.notices, r.output.slice(-1500)].join(
    "\n",
  );
}

/**
 * Runs vitest in a package with the gate's flags and reads its JSON report.
 * Returns `{ tests, failedFiles, problem, outputs }` (`outputs`: the paths of its report, its
 * results file and its raw output, which live in `outputFolder`); if the package passes its limit,
 * it also returns `notFinished` (with the path of its trace) and no `problem`: it is not a failure
 * of a test. If it finished on its own and with no report, it returns `withoutReport: true` and the
 * `problem` says how it ended.
 */
export async function runVitest({
  tree,
  pkg,
  files = [],
  outputFolder,
  env,
  requireAssertions = true,
  phase = "P",
  withLocation = false,
  slice = null,
  limitMs = PACKAGE_TIME_LIMIT_MS,
}) {
  mkdirSync(outputFolder, { recursive: true });
  // `slice` (`2/5`): only that slice of the files of the package, split by vitest itself (ADR 0301).
  const sliceSuffix = slice === null ? "" : `-${slice.replace("/", "de")}`;
  const name = `${pkg.replaceAll("/", "_")}-${files.length}${sliceSuffix}`;
  const json = join(outputFolder, `${name}.json`);
  const reportData = join(outputFolder, `${name}.reporte`);
  // Vitest's raw output stays next to its report: if the package fails, it is saved with it (ADR 0206).
  const rawLine = join(outputFolder, `${name}.salida.txt`);
  const outputs = [json, reportData, rawLine];
  const withNothing = { tests: [], failedFiles: [], switchedOff: [], outputs };
  const previous = await previousSteps(tree, pkg, env);
  if (previous !== null) return { ...withNothing, problem: previous };
  const bin = vitestBin(tree);
  const command = `vitest run ${files.join(" ")}`.trim();
  const r = await runCommand(
    bin,
    [
      "run",
      "--reporter=json",
      `--reporter=${REPORTER}`,
      `--outputFile=${json}`,
      ...(requireAssertions ? ["--expect.requireAssertions=true"] : []),
      "--allowOnly=false",
      "--retry=0",
      ...(withLocation ? ["--includeTaskLocation"] : []),
      ...(slice === null ? [] : [`--shard=${slice}`]),
      ...files,
    ],
    {
      cwd: join(tree, pkg),
      env: { ...env, [REPORT_VARIABLE]: reportData },
      limitMs,
      notice: newNotice(),
      onExpiry: onVitestExpiry({ tree, pkg, phase, env, limitMs, reportData, command }),
      onDiscard: discardTrace,
      outputAt: rawLine,
    },
  );
  if (r.expired) {
    return { ...withNothing, problem: null, notFinished: notFinished({ pkg, phase, r }) };
  }
  if (!existsSync(json)) {
    const what = `vitest left no report in phase ${phase}`;
    return {
      ...withNothing,
      withoutReport: true,
      problem: await withoutReport({ what, tree, pkg, phase, command, env, reportData, r }),
    };
  }
  let readResult;
  let switchedOff;
  try {
    readResult = readVitestReport(json, tree);
    switchedOff = readReport(reportData, { pkg, tree, requireAssertions });
  } catch (error) {
    return { ...withNothing, problem: unreadableReport(pkg, error) };
  }
  // An error that belongs to no test and no file (a rejected promise nobody caught, for example)
  // leaves vitest with a non-zero code and all the tests green: it is not accepted.
  const hasFailure =
    readResult.tests.some((p) => p.status === "failed") || readResult.failedFiles.length > 0;
  if (r.code !== 0 && !hasFailure) {
    return {
      ...readResult,
      switchedOff,
      outputs,
      unexplained: true,
      problem: `${pkg}: vitest exited with ${r.code} without a single failed test or file (an uncaught error?; ${howItEnded(r)}):\n${r.output.slice(-1200)}`,
    };
  }
  return { ...readResult, switchedOff, outputs, problem: null };
}

function unreadableReport(pkg, error) {
  return `${pkg}: could not read what the run of its tests left: ${error.message}`;
}

/** The gate's reporter: it lives next to this file, in main's copy. */
const REPORTER = join(dirname(fileURLToPath(import.meta.url)), "reportero.mjs");

/**
 * Reads what the gate's reporter left and returns the rules the run did not meet (none of them can
 * be declared): a project where the flags do not apply, or a test that passed after retrying. If the
 * reporter left nothing, the run cannot be taken as good.
 */
export function readReport(reportData, { pkg, tree, requireAssertions }) {
  if (!existsSync(reportData)) {
    return [
      `${pkg}: the gate's reporter did not run, so there is no knowing whether its rules applied`,
    ];
  }
  const payload = readFileSync(reportData, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
  const projects = payload.filter((datum) => datum.kind === "proyecto");
  if (projects.length === 0) {
    return [`${pkg}: the gate's reporter saw no vitest project`];
  }
  const switchedOff = [];
  const root = realpathSync(tree);
  for (const project of projects) {
    const whichOne = project.name === "" ? pkg : `${pkg} (project ${project.name})`;
    const missingOnes = [];
    if (requireAssertions && !project.requiresAssertions) missingOnes.push("requiring assertions");
    if (project.retries !== 0) missingOnes.push("no retries");
    if (project.allowsOnly) missingOnes.push("no isolated tests");
    if (requireAssertions && project.atOnce) {
      missingOnes.push(
        "tests one at a time (run together, vitest does not know which test each assertion belongs to)",
      );
    }
    if (missingOnes.length > 0) {
      switchedOff.push(
        `${whichOne}: its configuration leaves rules of the gate without effect (cannot be declared): ${missingOnes.join("; ")}`,
      );
    }
  }
  for (const datum of payload.filter((d) => d.kind === "reintento")) {
    let file = datum.file;
    try {
      file = relative(root, realpathSync(datum.file));
    } catch {
      // left as it came
    }
    switchedOff.push(
      `Test that passed only after retrying ${datum.times} time or times (cannot be declared): ${file} :: ${datum.name}`,
    );
  }
  return switchedOff;
}

/** Turns the JSON report into a list of tests with their stable identifier. */
export function readVitestReport(json, tree) {
  const report = JSON.parse(readFileSync(json, "utf8"));
  const root = realpathSync(tree);
  const tests = [];
  const failedFiles = [];
  for (const file of report.testResults) {
    const filePath = relative(root, realpathSync(file.name));
    // A file that fails with no failed test did not load, or a hook failed (`beforeAll`): its tests
    // are left skipped because of that, and the cause is the file.
    const someFailure = file.assertionResults.some((testScript) => testScript.status === "failed");
    if (file.status === "failed" && !someFailure) {
      failedFiles.push({ file: filePath, message: (file.message ?? "").slice(0, 400) });
    }
    for (const testScript of file.assertionResults) {
      const name = [...(testScript.ancestorTitles ?? []), testScript.title].join(" > ");
      tests.push({
        file: filePath,
        name,
        id: `${filePath} :: ${name}`,
        status: testScript.status,
        message: (testScript.failureMessages ?? []).join(" ").slice(0, 400),
        line: testScript.location?.line ?? null,
      });
    }
  }
  return { tests, failedFiles };
}

/**
 * Lists a package's tests without running them, or only those of `files`. `vitest list` will not do: it leaves the titles of
 * `it.each` unexpanded (`%j`, `${name}`) and its names do not match the report's. Instead, running
 * with a name filter that nothing meets collects all the tests with their final name, counts them as
 * skipped and executes none (not even the `beforeAll` of their files).
 */
export async function listVitest({
  tree,
  pkg,
  files = [],
  outputFolder,
  env,
  limitMs = Math.min(LIST_TIME_LIMIT_MS, PACKAGE_TIME_LIMIT_MS),
}) {
  mkdirSync(outputFolder, { recursive: true });
  const json = join(outputFolder, `lista-${pkg.replaceAll("/", "_")}.json`);
  const previous = await previousSteps(tree, pkg, env);
  if (previous !== null) return { ids: new Set(), problem: previous, failedFiles: [] };
  const command = "vitest run -t <nothing> (lists the tests without running them)";
  const r = await runCommand(
    vitestBin(tree),
    [
      "run",
      "-t",
      "__ninguna_prueba_se_llama_asi__",
      "--reporter=json",
      `--outputFile=${json}`,
      ...files,
    ],
    {
      cwd: join(tree, pkg),
      env,
      limitMs,
      notice: newNotice(),
      onExpiry: onVitestExpiry({ tree, pkg, phase: "list", env, limitMs, command }),
      onDiscard: discardTrace,
    },
  );
  if (r.expired) {
    return {
      ids: new Set(),
      failedFiles: [],
      problem: null,
      notFinished: notFinished({ pkg, phase: "list", r }),
    };
  }
  if (!existsSync(json)) {
    const what = "could not list the tests";
    return {
      ids: new Set(),
      failedFiles: [],
      problem: await withoutReport({ what, tree, pkg, phase: "list", command, env, r }),
    };
  }
  let readResult;
  try {
    readResult = readVitestReport(json, tree);
  } catch (error) {
    return { ids: new Set(), problem: unreadableReport(pkg, error), failedFiles: [] };
  }
  const { tests, failedFiles } = readResult;
  // A non-zero code with no file and no test to explain it is a list that may be cut short: the
  // tests missing from it could be deleted without anyone noticing.
  const explained = failedFiles.length > 0 || tests.some((p) => p.status === "failed");
  const problem =
    r.code === 0 || explained
      ? null
      : `${pkg}: the list of its tests cannot be taken as complete: vitest exited with ${r.code} without saying which file failed:\n${r.output.slice(-1000)}`;
  return { ids: new Set(tests.map((p) => p.id)), problem, failedFiles };
}

/** The packages with `package.json` of a tree and whom they depend on within the repo. */
export function packageGraph(tree) {
  const packages = new Map();
  for (const root of PACKAGE_ROOTS) {
    const folder = join(tree, root);
    if (!existsSync(folder)) continue;
    for (const name of readDirNames(folder)) {
      const manifest = join(folder, name, "package.json");
      if (!existsSync(manifest)) continue;
      const json = JSON.parse(readFileSync(manifest, "utf8"));
      const declaredOnes = [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ].flatMap((field) => Object.keys(json[field] ?? {}));
      packages.set(`${root}/${name}`, { name: json.name, declaredOnes: new Set(declaredOnes) });
    }
  }
  return packages;
}

/** The packages that depend, directly or indirectly, on `pkg` (looking at several graphs). */
export function dependentsOf(pkg, graphs) {
  const result = new Set();
  const pending = [pkg];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const graph of graphs) {
      const name = graph.get(current)?.name;
      if (name === undefined) continue;
      for (const [other, { declaredOnes }] of graph) {
        if (declaredOnes.has(name) && !result.has(other) && other !== pkg) {
          result.add(other);
          pending.push(other);
        }
      }
    }
  }
  return result;
}

// The node:test tests (scripts and deployment). node has no "require assertions", but it does say
// which test was skipped or left pending, and that is not allowed (ADR 0119).
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inParallel, PARALLEL, runCommand, setting } from "./ejecutar.mjs";

/** The reporter with line numbers: it lives next to this file, in main's copy. */
const WITH_LINES = join(dirname(fileURLToPath(import.meta.url)), "reportero-node.mjs");
/** Where a test running in a container sees it. */
const WITH_LINES_IN_CONTAINER = "/compuerta/reportero-node.mjs";

/** Reads what the reporter with line numbers left. Whatever is not one of its lines is skipped. */
export function readLineMarks(text) {
  const tests = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith('{"name":')) continue;
    // A line of its own that cannot be read is a test that would get lost: it is an error.
    tests.push(JSON.parse(line));
  }
  return tests;
}

/** Tests that only run on Linux: on another system they go in a Linux container. */
export const LINUX_ONLY = ["deploy/backup.test.mjs"];

/** TAP writes `\#` and `\\` for `#` and `\` in names: without this they do not match the other reader's. */
const unescaped = (name) => name.replace(/\\([#\\])/g, "$1");

/** Reads the TAP output of `node --test` and returns each test with its status. */
export function readTap(text) {
  const stack = [];
  const tests = [];
  for (const line of text.split("\n")) {
    const indentation = /^( *)/.exec(line)[1].length;
    const level = Math.floor(indentation / 4);
    const subtest = /^ *# Subtest: (.*)$/.exec(line);
    if (subtest) {
      stack.length = level;
      stack[level] = unescaped(subtest[1]);
      continue;
    }
    const result = /^ *(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO|skip|todo).*)?$/.exec(line);
    if (!result) continue;
    const [, verdict, name, directive] = result;
    const ancestorsList = stack.slice(0, level);
    const fullName = [...ancestorsList, unescaped(name)].join(" > ");
    let status = verdict === "ok" ? "passed" : "failed";
    if (directive !== undefined) status = directive.toLowerCase() === "skip" ? "skipped" : "todo";
    tests.push({ name: fullName, status });
  }
  return tests;
}

/**
 * Runs the given node:test tests in a tree, one file per process (so each test knows which file it
 * comes from). On a system that is not Linux, the Linux-only ones run in a container.
 *
 * With `outputFolder`, each file's raw output is left there (`<file>.salida.txt`, with `/` changed
 * to `_`), so that the gate can keep it if it fails (ADR 0206). Each file's results go in `files`:
 * `{ file, output, problem, tests }`, with `output` as `null` when there is no folder.
 */
export async function runNode({
  tree,
  files,
  env: environment,
  platformName = process.platform,
  withLines = false,
  outputFolder = null,
}) {
  if (outputFolder !== null) mkdirSync(outputFolder, { recursive: true });
  // If the gate itself runs inside `node --test` (its own tests), node thinks each test it spawns is
  // recursive and does not run it.
  const { NODE_TEST_CONTEXT: _context, ...env } = environment;
  const jobs = files.map((file) => async () => {
    const inContainer = platformName !== "linux" && LINUX_ONLY.includes(file);
    // The container gets a name of its own for this run. Killing the docker client does not stop the
    // container: if the test hangs or the gate is cut, it is removed by its name.
    const container = `compuerta-${randomUUID()}`;
    const outputAt =
      outputFolder === null ? null : join(outputFolder, `${file.replaceAll("/", "_")}.salida.txt`);
    const r = inContainer
      ? await runCommand(
          "docker",
          [
            "run",
            "--rm",
            "--name",
            container,
            "-v",
            `${tree}:/repo:ro`,
            ...(withLines ? ["-v", `${WITH_LINES}:${WITH_LINES_IN_CONTAINER}:ro`] : []),
            "-w",
            "/repo",
            setting("COMPUERTA_IMAGEN_NODE", "node:24-bookworm-slim"),
            "node",
            "--test",
            `--test-reporter=${withLines ? WITH_LINES_IN_CONTAINER : "tap"}`,
            file,
          ],
          {
            cwd: tree,
            env,
            onKill: () => spawnSync("docker", ["rm", "-f", "-v", container], { stdio: "ignore" }),
            outputAt,
          },
        )
      : await runCommand(
          "node",
          ["--test", `--test-reporter=${withLines ? WITH_LINES : "tap"}`, file],
          { cwd: tree, env, outputAt },
        );
    let rawResults = [];
    let unreadable = null;
    try {
      rawResults = withLines ? readLineMarks(r.output) : readTap(r.output);
    } catch (error) {
      unreadable = `${file}: could not read what its run left: ${error.message}`;
    }
    const readLines = rawResults.map((p) => ({
      ...p,
      file,
      id: `${file} :: ${p.name}`,
    }));
    let problem = null;
    // It ran and was read, but did not end well: that is not the same as not being able to read anything.
    let incompleteResult = false;
    if (unreadable !== null) problem = unreadable;
    else if (r.expired) {
      problem = `${file}: did not finish: possible hang`;
      incompleteResult = true;
    } else if (readLines.length === 0)
      problem = `${file}: left no results (exited with ${r.code}):\n${r.output.slice(-1200)}`;
    else if (r.code !== 0 && !readLines.some((p) => p.status === "failed")) {
      // The output is kept only up to a limit: the failure may have been left out of what was read.
      problem = `${file}: exited with ${r.code} with no failed test in what could be read:\n${r.output.slice(-1200)}`;
      incompleteResult = true;
    }
    return {
      readLines,
      problem,
      incompleteResult: incompleteResult ? file : null,
      file: { file, output: outputAt, problem, tests: readLines },
    };
  });
  const results = await inParallel(jobs, PARALLEL);
  return {
    tests: results.flatMap((r) => r.readLines),
    problems: results.map((r) => r.problem).filter((p) => p !== null),
    incomplete: results
      .filter((r) => r.incompleteResult !== null)
      .map((r) => ({ file: r.incompleteResult, problem: r.problem })),
    files: results.map((r) => r.file),
  };
}

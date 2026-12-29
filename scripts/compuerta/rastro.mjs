// The trace of a package that did not finish (ADR 0129): what is saved when a package passes its
// limit, before killing it, in a file that survives the run.
//
// Three things, each with its own deadline and all at once: the end of the package's output, the
// processes of its group and what the database sessions are waiting for. What does not answer is
// noted and it carries on: collecting the trace can never leave the gate waiting, or change the
// verdict.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cleanLine,
  cleanQuery,
  cleanText,
  DATABASE_PREFIX,
  onOneLine,
  redactValues,
  secretValues,
} from "./limpieza.mjs";

const DATABASE_CHILD = join(dirname(fileURLToPath(import.meta.url)), "rastro-base.mjs");

/** How many traces are kept in the folder: when a new one is written the oldest are deleted. */
export const TRACES_KEPT = 20;
/** How much of the package's output is kept (the end). */
const OUTPUT_LIMIT = 100_000;
/** How many processes are listed. */
const PROCESS_LIMIT = 200;
/** How many rows of each database list are written, whatever whoever sends them says. */
const DATABASE_ROW_LIMIT = 100;

/**
 * The traces this process wrote. A run does not prune its own: its summary names them, and with more
 * than 20 in one run (16 packages, up to four steps each) it was deleting the first ones before
 * showing them. The next run prunes them.
 */
const ofThisRun = new Set();

/** The name of a trace: date, package and 8 random hex digits (never a process number). */
const NAME = /^\d{8}T\d{6}Z-[A-Za-z0-9_.-]+-[0-9a-f]{8}\.txt$/;

/**
 * The folder of the traces: the user's cache one (`$XDG_CACHE_HOME/mixto/compuerta-rastros`, or
 * `~/.cache/mixto/compuerta-rastros`), or whatever `COMPUERTA_RASTROS` says.
 */
export function tracesFolder(env = process.env) {
  if ((env.COMPUERTA_RASTROS ?? "") !== "") return env.COMPUERTA_RASTROS;
  const cache = (env.XDG_CACHE_HOME ?? "") !== "" ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
  return join(cache, "mixto", "compuerta-rastros");
}

/** How long the whole collection may take. */
export function collectionTimeout(env = process.env) {
  const value = Number(env.COMPUERTA_RECOLECCION_MS);
  return Number.isFinite(value) && value > 0 ? value : 20_000;
}

function dateForName(after) {
  return after.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
}

/** Turns the list from `ps` into processes: the package's group and what hangs from it. */
export function groupProcesses(psText, group) {
  const everyOne = [];
  for (const line of psText.split("\n")) {
    const pieces = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
    if (pieces === null) continue;
    everyOne.push({
      pid: Number(pieces[1]),
      ppid: Number(pieces[2]),
      group: Number(pieces[3]),
      elapsed: pieces[4],
      status: pieces[5],
      command: pieces[6],
    });
  }
  const chosen = new Map(everyOne.filter((p) => p.group === group).map((p) => [p.pid, p]));
  // What went to another group but still hangs from a process of the package: it is its own too.
  let grew = true;
  while (grew) {
    grew = false;
    for (const processEntry of everyOne) {
      if (!chosen.has(processEntry.pid) && chosen.has(processEntry.ppid)) {
        chosen.set(processEntry.pid, { ...processEntry, otherGroup: true });
        grew = true;
      }
    }
  }
  return [...chosen.values()].sort((a, b) => a.pid - b.pid);
}

/**
 * From what the gate's reporter (`reportero.mjs`) noted down, the files and tests that started and
 * did not finish: what vitest had under way when the package hung.
 */
export function inProgressPerReport(reportText) {
  const files = new Map();
  const tests = new Map();
  for (const line of reportText.split("\n")) {
    if (line.trim() === "") continue;
    let datum;
    try {
      datum = JSON.parse(line);
    } catch {
      continue; // a line cut halfway
    }
    if (datum === null || typeof datum !== "object") continue;
    // The file is written by vitest's process, where PR code runs: what is not text is taken as
    // text, and it never brings the collection down.
    const file = String(datum.file ?? "");
    const name = String(datum.name ?? "");
    if (datum.kind === "archivo-inicio") files.set(file, file);
    else if (datum.kind === "archivo-fin") files.delete(file);
    else if (datum.kind === "prueba-inicio") tests.set(`${file} :: ${name}`, { file, name });
    else if (datum.kind === "prueba-fin") tests.delete(`${file} :: ${name}`);
  }
  return { files: [...files.values()], tests: [...tests.values()] };
}

/** A whole number from what the database child sent, or `-`. */
function integer(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && /^-?\d{1,18}$/.test(value) ? value : "-";
}

/** A word of the ones Postgres uses (a state, a lock type, a wait event), or `-`. */
function word(value) {
  return typeof value === "string" && /^[A-Za-z0-9_ ().:-]{1,64}$/.test(value) ? value : "-";
}

/** A name somebody chose (a database, an application): on one line, clean and short. */
function name(value, secrets) {
  if (typeof value !== "string" || value === "") return "-";
  return cleanLine(onOneLine(value), secrets).slice(0, 100);
}

function rows(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row) => row !== null && typeof row === "object")
    .slice(0, DATABASE_ROW_LIMIT);
}

/**
 * Gives a text shape to what the database child answered. The child loads `pg` from the PR's tree,
 * so its answer is data from outside: here each field is checked and cleaned again (a number is a
 * number, a Postgres word is a word, the query loses its values again, and nothing carries a line
 * break or a known secret value). What does not fit comes out as `-`.
 */
export function databaseText(datum, secrets = []) {
  if (datum === null || typeof datum !== "object") {
    return ["Could not collect what the database is waiting for."];
  }
  if (datum.status !== "ok") {
    const reason =
      typeof datum.reason === "string" ? cleanLine(onOneLine(datum.reason), secrets) : "-";
    return [`Could not collect what the database is waiting for: ${reason}`];
  }
  const lines = [
    "Sessions of the whole server (several packages run at once: there is no knowing which belong to this one).",
    "Only those that are not idle or are blocked.",
    "",
  ];
  const sessions = rows(datum.sessions);
  if (sessions.length === 0) lines.push("  (no session waiting or working)");
  for (const s of sessions) {
    const blockedBy = Array.isArray(s.blockedBy)
      ? s.blockedBy.slice(0, DATABASE_ROW_LIMIT).map(integer)
      : [];
    // Known values are struck out first: `cleanQuery` changes the numbers and, after that, a URL
    // coming inside is no longer recognized whole.
    const queryText =
      typeof s.queryText === "string"
        ? cleanQuery(redactValues(onOneLine(s.queryText), secrets))
        : "-";
    lines.push(
      `  pid ${integer(s.pid)} base=${name(s.base, secrets)} app=${name(s.application, secrets)} state=${word(s.status)} ` +
        `wait=${word(s.waitType)}/${word(s.waiting)} in_state=${integer(s.secondsInState)}s ` +
        `in_transaction=${integer(s.secondsInTransaction)}s blocked_by=[${blockedBy.join(",")}]`,
      `      query: ${queryText}`,
    );
  }
  lines.push("", "Ungranted locks (pg_locks):");
  const ungranted = rows(datum.ungranted);
  if (ungranted.length === 0) lines.push("  (none)");
  for (const c of ungranted) {
    lines.push(
      `  pid ${integer(c.pid)} ${word(c.kind)} ${word(c.mode)} base=${integer(c.base)} class=${integer(c.lockClass)} ` +
        `object=${integer(c.object)} subobject=${integer(c.subobject)} waiting_for=${integer(c.secondsInState)}s`,
    );
  }
  lines.push("", "Advisory locks granted, by session (the tests' reservations):");
  const reservations = rows(datum.reservations);
  if (reservations.length === 0) lines.push("  (none)");
  for (const r of reservations) {
    lines.push(
      `  pid ${integer(r.pid)} base=${name(r.base, secrets)} app=${name(r.application, secrets)} state=${word(r.status)} locks=${integer(r.locks)}`,
    );
  }
  return lines;
}

/**
 * The end of a package's output, up to `limit` characters. If it has to be cut, the cut falls
 * anywhere in a line, and half a line cannot be cleaned safely (from
 * `postgres://user:password@server` there may remain `ser:password@server`, which no longer has the
 * shape of a URL): the first line, the cut one, is not written. With no line break, nothing is left.
 *
 * `runCommand` reads at most the last 2,000,000 bytes of the output; those are always more
 * characters than this limit, so its cut goes through here too.
 */
export function outputTail(output, limit = OUTPUT_LIMIT) {
  const text = String(output ?? "");
  if (text.length <= limit) return text;
  const final = text.slice(-limit);
  const gap = final.indexOf("\n");
  return gap === -1 ? "" : final.slice(gap + 1);
}

/** Reads the line of JSON the database child left, or null. */
export function readDatabaseReply(output) {
  const line = output
    .split("\n")
    .reverse()
    .find((l) => l.startsWith(DATABASE_PREFIX));
  if (line === undefined) return null;
  try {
    return JSON.parse(line.slice(DATABASE_PREFIX.length));
  } catch {
    return null;
  }
}

/**
 * Deletes the oldest traces and leaves the `keep` most recent ones. It only touches files with the
 * name of a trace, never anything else; the `protectedOnes` (those of the run under way) are not
 * deleted even if there are more than `keep` or the disk's time makes them old.
 * Returns the notes of what could not be deleted: the verdict does not depend on that.
 */
export function pruneTraces(
  folder,
  { keep = TRACES_KEPT, protectedOnes = [], remove = unlinkSync } = {},
) {
  const noteList = [];
  let names;
  try {
    names = readdirSync(folder).filter((name) => NAME.test(name));
  } catch (error) {
    return [`could not read the traces folder to prune it: ${error.message}`];
  }
  const traces = [];
  for (const name of names) {
    const filePath = join(folder, name);
    try {
      const payload = lstatSync(filePath);
      if (payload.isFile()) traces.push({ name, filePath, timeText: payload.mtimeMs });
    } catch {
      // it disappeared meanwhile
    }
  }
  traces.sort((a, b) => b.timeText - a.timeText || (a.name < b.name ? 1 : -1));
  const toKeep = new Set(traces.slice(0, keep).map((r) => r.filePath));
  for (const filePath of protectedOnes) toKeep.add(filePath);
  for (const trace of traces) {
    if (toKeep.has(trace.filePath)) continue;
    try {
      remove(trace.filePath);
    } catch (error) {
      if (error?.code !== "ENOENT")
        noteList.push(`could not delete the old trace ${trace.name}: ${error.message}`);
    }
  }
  return noteList;
}

/** Writes the file with 0600 permissions in a 0700 folder, overwriting nothing. Returns its path. */
function writeTextFile(folder, baseName, text, after) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // A folder that already existed with other permissions is closed: what it keeps is not for everyone.
  try {
    chmodSync(folder, 0o700);
  } catch {
    // belongs to another user: written anyway, with the file at 0600
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const filePath = join(
      folder,
      `${dateForName(after)}-${baseName}-${randomBytes(4).toString("hex")}.txt`,
    );
    let fd;
    try {
      fd = openSync(filePath, "wx", 0o600);
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    return filePath;
  }
  throw new Error("could not pick a name that did not exist");
}

/**
 * Collects the trace of a command that passed its limit, or that finished on its own without leaving
 * what it had to (`end` says how), and saves it in a file. It never throws.
 * Returns `{ filePath, notices }`, or `{ filePath: null, reason, notices }` if not even the file
 * could be written.
 *
 * `runCommand` is the one in `ejecutar.mjs` (it is passed in so as not to import it in a circle).
 * The two parts that can hang (the list of processes and the database) run as separate processes,
 * each with its deadline and at once: if they do not answer, `runCommand` kills them and the trace
 * says so.
 */
export async function collectTrace({
  runCommand,
  tree,
  pkg,
  phase,
  command,
  limitMs,
  pid,
  output,
  env,
  reportData = null,
  end = null,
  after = new Date(),
}) {
  const notices = [];
  try {
    const timeoutMs = collectionTimeout(env);
    const secrets = secretValues(env);
    // `COMPUERTA_PS_MS` is for the gate's tests (ADR 0170): it gives `ps`, which always answers, a
    // deadline separate from the database's, which in them never answers.
    const psTimeoutMs = Number(env.COMPUERTA_PS_MS) || Math.min(5000, timeoutMs);
    const [ps, base] = await Promise.all([
      runCommand("ps", ["-axo", "pid=,ppid=,pgid=,etime=,state=,command="], {
        cwd: tree,
        env: { PATH: env.PATH ?? "" },
        limitMs: psTimeoutMs,
      }),
      (env.TEST_DATABASE_URL ?? "").trim() === ""
        ? Promise.resolve(null)
        : runCommand(process.execPath, [DATABASE_CHILD, tree], {
            cwd: tree,
            // Only what it needs: the child loads code from the PR's tree and does not see the rest of the environment.
            env: { PATH: env.PATH ?? "", TEST_DATABASE_URL: env.TEST_DATABASE_URL },
            limitMs: timeoutMs,
          }),
    ]);

    const lines = [
      end === null
        ? `Trace of a package that did not finish (test gate, ADR 0129)`
        : `Trace of a package that finished without leaving a report (test gate, ADR 0170)`,
      `Package: ${pkg}`,
      `Phase: ${phase}`,
      end === null
        ? `It passed the limit of ${Math.round(limitMs / 1000)} s; collected on ${after.toISOString()}`
        : `It finished on its own: ${cleanLine(end, secrets)}; collected on ${after.toISOString()}`,
      `Command: ${cleanLine(command, secrets)}`,
      "No environment variable and no query value is written here.",
      "",
      `== End of the package's output (up to ${OUTPUT_LIMIT} characters)`,
      cleanText(outputTail(output), secrets),
    ];
    if (reportData !== null) {
      lines.push("", "== What vitest had under way (according to the gate's reporter)");
      let inProgress = null;
      try {
        inProgress = inProgressPerReport(readFileSync(reportData, "utf8"));
      } catch {
        lines.push("Could not read what the reporter noted down.");
      }
      if (inProgress !== null) {
        const withoutTree = (filePath) => {
          const relativePath = relative(tree, filePath);
          return relativePath.startsWith("..") ? filePath : relativePath;
        };
        // A test's name can carry line breaks: here each one takes a single line.
        const clean = (text) => cleanLine(onOneLine(text), secrets);
        lines.push("Files that started and did not finish:");
        for (const file of inProgress.files.slice(0, PROCESS_LIMIT)) {
          lines.push(`  ${clean(withoutTree(file))}`);
        }
        if (inProgress.files.length === 0) lines.push("  (none)");
        lines.push("Tests that started and did not finish:");
        for (const testItem of inProgress.tests.slice(0, PROCESS_LIMIT)) {
          lines.push(`  ${clean(withoutTree(testItem.file))} :: ${clean(testItem.name)}`);
        }
        if (inProgress.tests.length === 0) lines.push("  (none)");
      }
    }
    lines.push("", "== Processes of the package's group (and those hanging from them)");
    if (ps.expired || ps.code !== 0) {
      lines.push(
        `Could not list the processes (${ps.expired ? `no answer in ${Math.round(psTimeoutMs / 1000)} s` : `exited with ${ps.code}`}).`,
      );
    } else {
      const processes = groupProcesses(ps.output, pid);
      lines.push("pid ppid group time status command");
      for (const p of processes.slice(0, PROCESS_LIMIT)) {
        lines.push(
          `${p.pid} ${p.ppid} ${p.group} ${p.elapsed} ${p.status} ${cleanLine(p.command, secrets)}${p.otherGroup ? "   (in another group, a child of one of the package's)" : ""}`,
        );
      }
      if (processes.length === 0) lines.push("(none: the group no longer existed)");
      if (processes.length > PROCESS_LIMIT)
        lines.push(`… and ${processes.length - PROCESS_LIMIT} more`);
    }
    lines.push("", "== What the database is waiting for");
    if (base === null) {
      lines.push("There is no TEST_DATABASE_URL: the database was not looked at.");
    } else if (base.expired) {
      lines.push(
        `The database did not answer in ${Math.round(timeoutMs / 1000)} s: it is noted and it carries on. There are no sessions to show.`,
      );
    } else {
      // An answer with another shape loses this section, not the whole trace.
      try {
        lines.push(...databaseText(readDatabaseReply(base.output), secrets));
      } catch {
        lines.push("Could not read what the database watcher answered.");
      }
    }
    lines.push("");

    const folder = tracesFolder(env);
    const filePath = writeTextFile(folder, pkg.replaceAll("/", "_"), lines.join("\n"), after);
    ofThisRun.add(filePath);
    for (const noteText of pruneTraces(folder, { protectedOnes: ofThisRun }))
      notices.push(noteText);
    return { filePath, notices };
  } catch (error) {
    return {
      filePath: null,
      reason: `could not save the trace: ${error instanceof Error ? error.message : String(error)}`,
      notices,
    };
  }
}

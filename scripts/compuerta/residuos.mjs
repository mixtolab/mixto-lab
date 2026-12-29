// No leftovers (K3, ADR 0139): what a run leaves alive or written and the next one is going to find.
// It is looked at around the last run, the one of the PR's test files, so that whatever a test the PR
// does not touch leaves behind does not fall on it.
//
// Each kind says what is "of this run": processes, those still in the group of a command the gate
// launched when that command finished; containers, the new ones that mount one of its folders;
// files, those git sees in the tree, which started clean; in Postgres, what was not there before
// (the run's server is its own). The gate removes and kills nothing of what it finds.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand, setting, watchGroups } from "./ejecutar.mjs";
import { cleanLine, secretValues } from "./limpieza.mjs";

export const SNAPSHOT_PREFIX = "RESIDUOS-BASE ";

const DATABASE_SNAPSHOT = join(dirname(fileURLToPath(import.meta.url)), "residuos-base.mjs");
/** How long a Postgres snapshot, and each git or docker command, is waited for before cutting it. */
const READ_TIMEOUT_MS = 15_000;
/** How long what is closing is given before calling it a leftover. It is cut as soon as nothing is left. */
const GRACE_MS = 10_000;
const PAUSE_MS = 500;
/** How many leftovers of one kind are named. */
const NAME_LIMIT = 25;

/** The Postgres servers looked at: the run's and the Postgres 17 one. */
const POSTGRES = ["TEST_DATABASE_URL", "TEST_PG17_URL"];

function read(commandLine, args, options = {}) {
  const r = spawnSync(commandLine, args, {
    encoding: "utf8",
    timeout: READ_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(
      `${commandLine} exited with ${r.status}: ${(r.stderr ?? "").trim().slice(0, 300)}`,
    );
  }
  return r.stdout;
}

export function readDatabaseSnapshot(output) {
  const line = output.split("\n").find((l) => l.startsWith(SNAPSHOT_PREFIX));
  if (line === undefined) throw new Error("it did not answer in time or did not leave its answer");
  const datum = JSON.parse(line.slice(SNAPSHOT_PREFIX.length));
  if (typeof datum?.error === "string") throw new Error(datum.error);
  const isValid = ["databases", "roles", "sessions"].every((sort) => Array.isArray(datum?.[sort]));
  if (!isValid) throw new Error("its answer does not carry databases, roles and sessions");
  return datum;
}

async function databaseSnapshot(tree, env, variable) {
  const script = setting("COMPUERTA_RESIDUOS_BASE", DATABASE_SNAPSHOT);
  const r = await runCommand(process.execPath, [script, tree, variable], {
    cwd: tree,
    env,
    limitMs: Number(setting("COMPUERTA_RESIDUOS_PLAZO_MS", String(READ_TIMEOUT_MS))),
  });
  return readDatabaseSnapshot(r.output);
}

/** The files of the tree that git sees changed or untracked (what is ignored does not count). */
function looseFiles(tree) {
  const output = read("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
    cwd: tree,
  });
  return output.split("\0").filter((l) => l !== "");
}

/** The key a `residuo:` declaration names for each kind of leftover: part of its syntax. */
const DECLARED_AS = {
  files: "archivos",
  processes: "procesos",
  containers: "contenedores",
  databases: "bases",
  roles: "roles",
  sessions: "sesiones",
};

/** The containers that exist. `null` if there is no docker: none could have been created from here. */
function containers(docker) {
  try {
    return read(docker, ["ps", "-a", "-q", "--no-trunc"]).split("\n").filter(Boolean);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Of the new containers, those that mount something of the run's folders. */
function containersOf(docker, ids, roots) {
  if (ids.length === 0) return [];
  const format =
    '{{.Name}}\t{{.Config.Image}}\t{{range .Mounts}}{{.Source}}|{{end}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}';
  const foundOnes = [];
  for (const id of ids) {
    let line;
    try {
      line = read(docker, ["inspect", "--format", format, id]).trim();
    } catch (error) {
      // Between the list and the query it may have been removed: then it is not a leftover. If it is still there, it could not be looked at.
      if (!(containers(docker) ?? []).includes(id)) continue;
      throw error;
    }
    const [name = "", image = "", mounts = ""] = line.split("\t");
    const theirs = mounts
      .split("|")
      .some((filePath) => roots.some((r) => filePath === r || filePath.startsWith(`${r}/`)));
    if (theirs) foundOnes.push(`${name.replace(/^\//, "")} (image ${image})`);
  }
  return foundOnes;
}

/** The lines of `ps -o pid=,pgid=,command=`. */
export function readProcesses(output) {
  const processes = [];
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const parts = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (parts === null)
      throw new Error(`I do not understand this ps line: ${cleanLine(line).slice(0, 80)}`);
    processes.push({ pid: Number(parts[1]), group: Number(parts[2]), command: parts[3] });
  }
  return processes;
}

export function processes() {
  const everyOne = readProcesses(
    read(setting("COMPUERTA_PS", "ps"), ["-axww", "-o", "pid=,pgid=,command="]),
  );
  // A list in which whoever asked for it is missing is not the list of processes.
  if (!everyOne.some((p) => p.pid === process.pid)) {
    throw new Error("the list of processes does not even include the gate itself");
  }
  return everyOne;
}

const waiting = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Takes the snapshot of before and starts watching the commands launched. Returns `finish()`, which
 * is called when the run ended and returns `{ reds, findings, report }`. What cannot be read is red,
 * is not declared and does not cut the rest. What failed before is not waited for again afterwards.
 */
export async function watchLeftovers({ tree, env, withDatabase, roots }) {
  const reds = [];
  const couldNotRead = (what, error) =>
    reds.push(`No leftovers: could not look at ${what}: ${error.message}`);
  const docker = setting("COMPUERTA_DOCKER", "docker");
  const before = { postgres: new Map() };
  try {
    before.containers = containers(docker);
  } catch (error) {
    couldNotRead("the containers", error);
  }
  for (const variable of withDatabase ? POSTGRES : []) {
    try {
      before.postgres.set(variable, await databaseSnapshot(tree, env, variable));
    } catch (error) {
      couldNotRead(`the Postgres of ${variable}`, error);
    }
  }
  const watcher = watchGroups();

  return {
    async finish() {
      const groups = watcher.stopLoad();
      reds.push(...groups.errors.map((e) => `No leftovers: could not look at the processes: ${e}`));
      // With no command between the two snapshots there was no run: what the processes, the
      // containers and the Postgres servers say does not speak of the tests. Only the files look at the whole tree.
      const hadRun = groups.finishedOnes > 0;
      const secrets = secretValues(env);
      const whereTheyMount = roots.flatMap((r) => {
        try {
          return [r, realpathSync(r)];
        } catch {
          return [r];
        }
      });
      const failedOnes = new Set();
      const check = async () => {
        const remaining = new Map();
        const note = (sort, names) => {
          if (names.length > 0) remaining.set(sort, [...(remaining.get(sort) ?? []), ...names]);
        };
        const attemptIt = async (what, readIt) => {
          if (failedOnes.has(what)) return;
          try {
            await readIt();
          } catch (error) {
            failedOnes.add(what);
            couldNotRead(what, error);
          }
        };
        // The tree started clean (the gate requires it), so everything git sees now was written by a
        // run, also a fixed-name file that P had already written.
        await attemptIt("the tree's files", () => {
          note("files", looseFiles(tree));
        });
        if (!hadRun) return remaining;
        await attemptIt("the processes", () => {
          if (groups.aliveOnes.length === 0) return;
          const after = processes();
          note(
            "processes",
            groups.aliveOnes.flatMap((v) =>
              after
                // The same number in the same group as when the command finished.
                .filter((p) => p.pid === v.pid && p.group === v.group)
                .map(
                  (p) => `pid ${p.pid}, left by \`${v.ofFile}\`: ${cleanLine(p.command, secrets)}`,
                ),
            ),
          );
        });
        if (before.containers) {
          await attemptIt("the containers", () => {
            const newOnes = (containers(docker) ?? []).filter(
              (id) => !before.containers.includes(id),
            );
            note("containers", containersOf(docker, newOnes, whereTheyMount));
          });
        }
        for (const [variable, snapshotData] of before.postgres) {
          await attemptIt(`the Postgres of ${variable}`, async () => {
            const after = await databaseSnapshot(tree, env, variable);
            for (const sort of ["databases", "roles"]) {
              const thereWas = new Set(snapshotData[sort]);
              note(
                sort,
                after[sort].filter((n) => !thereWas.has(n)).map((n) => `${n} (${variable})`),
              );
            }
            const sessions = new Set(snapshotData.sessions.map((s) => s.id));
            note(
              "sessions",
              after.sessions
                .filter((s) => !sessions.has(s.id))
                .map((s) => `${s.text} (${variable})`),
            );
          });
        }
        return remaining;
      };
      const grace = Number(setting("COMPUERTA_RESIDUOS_GRACIA_MS", String(GRACE_MS)));
      const until = Date.now() + grace;
      let remaining = await check();
      while (remaining.size > 0 && Date.now() < until) {
        await waiting(PAUSE_MS);
        remaining = await check();
      }
      const findings = [...remaining].map(([sort, names]) => ({
        kind: "residuo",
        key: DECLARED_AS[sort],
        message:
          `The run of the PR's tests left ${sort}:\n    ` +
          [
            ...names.slice(0, NAME_LIMIT),
            ...(names.length > NAME_LIMIT ? [`… and ${names.length - NAME_LIMIT} more`] : []),
          ].join("\n    "),
      }));
      const wholePostgres =
        before.postgres.size === POSTGRES.length &&
        POSTGRES.every((variable) => !failedOnes.has(`the Postgres of ${variable}`));
      const filesChecked = failedOnes.has("the tree's files") ? [] : ["files"];
      const looked = {
        hadRun,
        withDatabase,
        withDocker: before.containers !== null,
        checksDone: [
          ...(!hadRun || failedOnes.has("the processes") || groups.errors.length > 0
            ? []
            : ["processes"]),
          ...(hadRun && before.containers && !failedOnes.has("the containers")
            ? ["containers"]
            : []),
          ...filesChecked,
          ...(hadRun && wholePostgres ? ["databases", "roles", "sessions"] : []),
        ],
      };
      return { reds, findings, looked, report: reportOf(looked, findings) };
    },
  };
}

function reportOf({ hadRun, withDatabase, withDocker, checksDone }, findings) {
  const what = checksDone.join(", ");
  if (!hadRun) {
    return (
      "No leftovers: no test of the PR ran after the snapshot, so what its processes, containers " +
      "and databases leave was not looked at (what the rest of the suite leaves is not looked at); " +
      `looked at ${what || "nothing"}; ${findings.length} kind(s) remained`
    );
  }
  return (
    `No leftovers: looked at ${what}; ${findings.length} kind(s) remained` +
    (withDatabase ? "" : "; main does not declare `pg`, so there are no databases to look at") +
    (withDocker ? "" : "; there is no docker, so there are no containers")
  );
}

/**
 * What each machine that ran a share of the PR's tests found (ADR 0301), as one single look: any red
 * or leftover of one of them stands, and something counts as looked at only if every machine that ran
 * tests looked at it.
 */
export function joinLeftovers(each) {
  const byKind = new Map();
  for (const finding of each.flatMap((e) => e.findings)) {
    const same = byKind.get(finding.key);
    byKind.set(
      finding.key,
      same === undefined
        ? finding
        : { ...same, message: `${same.message}\n    ${finding.message}` },
    );
  }
  const findings = [...byKind.values()];
  const ran = each.filter((e) => e.looked.hadRun);
  const from = ran.length > 0 ? ran : each;
  const looked = {
    ...from[0].looked,
    withDocker: from.every((e) => e.looked.withDocker),
    checksDone: from[0].looked.checksDone.filter((sort) =>
      from.every((e) => e.looked.checksDone.includes(sort)),
    ),
  };
  return {
    reds: [...new Set(each.flatMap((e) => e.reds))],
    findings,
    looked,
    report: reportOf(looked, findings),
  };
}

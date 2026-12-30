// Splits the long work of the test gate across several machines (ADR 0301).
//
// The gate has three ways to run, and the rules it judges with are the same in all of them:
//   - whole (default, and the only one on a developer's machine): it runs everything and judges;
//   - `--parte k/n --dejar-en <folder>`: it runs only its share of the units and leaves each result
//     in the folder. It does not judge anything;
//   - `--juntar <folder>`: it reads the results of the n parts instead of running those units, runs
//     the rest and judges.
// What is said of a machine and not of a unit (whether it was loaded, what was left behind) is left
// by every part with `leave`, and whoever joins reads all of them with `fromEachPart`.
//
// A unit is the smallest piece that is handed out: the list of a package, the run of a package (or a
// slice of it, if it is very large) or one node:test file. Every machine works out the same split,
// because it only depends on the two revisions. A result that is missing, or that belongs to other
// revisions, is an error: the gate never takes for granted something that nobody ran.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inParallel, setting } from "./ejecutar.mjs";

/**
 * Seconds of the slow test files, those of ten or more, measured in CI on 2026-12-29. A run lasts what
 * its slowest file does, so without them the parts come out uneven: the slices of `apps/web` go from 20
 * to 170 seconds. They only balance the parts: an old number makes one part longer, it never leaves
 * anything out.
 */
const FILE_SECONDS = {
  "apps/web": {
    "src/server/query-pushdown-sqlserver.test.ts": 133,
    "src/server/query-pushdown-mysql.test.ts": 104,
    "src/server/widget-formulas-source.test.ts": 73,
    "src/app/api/permisos.test.ts": 55,
    "src/server/query-pushdown.test.ts": 54,
    "src/server/saved-datasets.test.ts": 52,
    "src/server/query-jobs.test.ts": 50,
    "src/server/model-engine.test.ts": 47,
    "src/server/query-load.test.ts": 47,
    "src/server/query-cache-stale.test.ts": 45,
    "src/server/auth/password-storage.test.ts": 33,
    "src/server/auth/agent-grants.test.ts": 29,
    "src/server/files-million.test.ts": 28,
    "src/server/model-saved.test.ts": 24,
    "src/server/query-cache.test.ts": 23,
    "src/server/agent-door/leaks.test.ts": 23,
    "src/server/auth/password-hash.test.ts": 21,
    "src/server/shape-runner.test.ts": 19,
    "src/server/agent-door/door.test.ts": 18,
    "src/server/files.test.ts": 18,
    "src/server/query-jobs-access.test.ts": 17,
    "src/server/connection-delete.test.ts": 17,
    "src/server/query-jobs-cache.test.ts": 16,
    "src/server/page-data.test.ts": 16,
    "src/startup-limits.test.ts": 14,
    "src/server/invitations.test.ts": 14,
    "src/server/agent-door/activity.test.ts": 13,
    "src/server/resource-load-spreadsheet.test.ts": 13,
    "src/server/query-compare.test.ts": 13,
    "src/server/setup.test.ts": 13,
    "src/server/data-access.test.ts": 12,
    "src/e2e-turno.test.ts": 12,
    "src/server/members-sessions.test.ts": 10,
    "src/server/members.test.ts": 10,
  },
  "packages/charts": {
    "src/drawn.test.ts": 26,
    "src/hostile-text.test.ts": 18,
  },
  "packages/connector-files": {
    "src/connector.test.ts": 10,
  },
  "packages/connector-mysql": {
    "src/mysql.formulas.test.ts": 125,
  },
  "packages/connector-online-spreadsheet": {
    "src/dates.test.ts": 27,
    "src/connector.test.ts": 23,
  },
  "packages/connector-postgres": {
    "src/postgres.formulas.test.ts": 19,
    "src/postgres.test.ts": 17,
  },
  "packages/connector-sqlserver": {
    "src/mssql.test.ts": 60,
    "src/mssql.formulas.test.ts": 34,
    "src/conformance.test.ts": 12,
  },
  "packages/connectors": {
    "src/conformance/conformance.test.ts": 17,
  },
  "packages/db": {
    "src/migrate.test.ts": 36,
    "src/pool.test.ts": 12,
  },
  "packages/platform": {
    "src/result-cache/result-cache.test.ts": 17,
    "src/materialization/postgres.test.ts": 13,
    "src/materialization/reader-pool.test.ts": 12,
  },
  "packages/query": {
    "src/measure/shape-measure.test.ts": 42,
  },
  "packages/reference-data": {
    "src/complexities.test.ts": 10,
  },
  "packages/source-kit": {
    "src/retention.test.ts": 46,
    "src/workbook.test.ts": 16,
  },
};
/** Seconds of any other test file. */
const OTHER_FILE = 1;
/** Seconds a package takes before its first test, where it is more than one. */
const TO_START = { "apps/web": 8, "packages/connector-plantilla": 40 };
/** How many files vitest gets through at once on a CI machine. */
const AT_ONCE = 3;
/** Seconds of the slow script tests, which run one by one. */
const SCRIPT_SECONDS = {
  "scripts/compuerta.test.mjs": 35,
  "scripts/compuerta-hung.test.mjs": 25,
  "scripts/compuerta-packages.test.mjs": 40,
  "scripts/compuerta-parts.test.mjs": 60,
  "scripts/compuerta-repeats.test.mjs": 45,
  "scripts/compuerta-settings.test.mjs": 70,
  "scripts/compuerta-tests.test.mjs": 65,
  "scripts/independent-connectors.test.mjs": 60,
  "scripts/create-widget.test.mjs": 35,
  "scripts/generate-migration.test.mjs": 26,
};
/** From this many test files on, a package is cut into slices. */
export const FILES_TO_SLICE = Number(setting("COMPUERTA_ARCHIVOS_POR_TRAMO", "100"));

/**
 * The files that `vitest --shard=<slice>` runs out of these: in the order of the hash of their path, cut
 * by number. It is only used to weigh the slice; which files run is decided by vitest.
 */
export function filesOfSlice(files, index, count) {
  const hash = (file) => createHash("sha1").update(`/${file}`).digest("hex");
  const inOrder = files
    .map((file) => ({ file, hash: hash(file) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : 1));
  const size = Math.floor(files.length / count);
  const larger = files.length % count;
  const start = (index - 1) * size + Math.min(index - 1, larger);
  return inOrder.slice(start, start + size + (index <= larger ? 1 : 0)).map(({ file }) => file);
}

/**
 * Seconds of a run of vitest over these files of a package, or over one slice of them: as long as the
 * slowest one, or as all of them in turns if that is more.
 */
export function weightOfPackage(pkg, files, index = 1, slices = 1) {
  const seconds = filesOfSlice(files, index, slices).map(
    (file) => FILE_SECONDS[pkg]?.[file] ?? OTHER_FILE,
  );
  const all = seconds.reduce((sum, s) => sum + s, 0);
  return (TO_START[pkg] ?? 1) + Math.max(all / AT_ONCE, ...seconds);
}
/**
 * How many slices for each part. vitest cuts by number of files, so one slice can take eight times as
 * long as another: with two per part, the heavy ones are spread out.
 */
const SLICES_PER_PART = 2;

/** With one process per core keeping the machine busy, a run takes about twice as long. */
export const TIMES_UNDER_LOAD = 2;

export const weightOfScript = (file, bytes) => SCRIPT_SECONDS[file] ?? 1 + bytes / 2500;
export const weightOfList = (files) => 3 + files * 0.35;

/** Hands out the units: the heaviest first, each to the part with the least work so far. */
export function assign(units, loads) {
  const byWeight = units
    .map((unit, i) => ({ i, key: unit.key, weight: unit.weight }))
    .sort((a, b) => b.weight - a.weight || (a.key < b.key ? -1 : 1));
  const owners = new Array(units.length);
  for (const { i, weight } of byWeight) {
    const part = loads.indexOf(Math.min(...loads));
    owners[i] = part;
    loads[part] += weight;
  }
  return owners;
}

function readPart(text) {
  const found = /^(\d+)\/(\d+)$/.exec(text);
  const [part, total] = found === null ? [0, 0] : [Number(found[1]), Number(found[2])];
  if (part < 1 || part > total) throw new Error(`--parte goes as k/n, with k from 1 to n: ${text}`);
  return { part, total };
}

const fileOf = (folder, phase, key) =>
  join(folder, `${phase}-${createHash("sha256").update(key).digest("hex").slice(0, 24)}.json`);

/** JSON with sets: the list of a package travels as one. */
const pack = (value) =>
  JSON.stringify(value, (_key, v) => (v instanceof Set ? { __set: [...v] } : v));
const unpack = (text) =>
  JSON.parse(text, (_key, v) => (Array.isArray(v?.__set) ? new Set(v.__set) : v));

/** The output files of a run (`outputs` of vitest, `files[].output` of node:test), renamed. */
function mapOutputs(result, change) {
  if (Array.isArray(result.outputs)) return { ...result, outputs: result.outputs.map(change) };
  if (Array.isArray(result.files)) {
    return {
      ...result,
      files: result.files.map((a) => ({ ...a, output: a.output && change(a.output) })),
    };
  }
  return result;
}

const partKey = (part, total) => `part ${part}/${total}`;

export function createSplit(options, { main, tip }) {
  const { parte: requestedPart, juntar: joinFrom } = options;
  const leaveIn = options["dejar-en"];
  if (requestedPart !== undefined && joinFrom !== undefined) {
    throw new Error("--parte and --juntar do not go together");
  }
  if ((requestedPart === undefined) !== (leaveIn === undefined)) {
    throw new Error("--parte and --dejar-en always go together");
  }

  if (joinFrom !== undefined) {
    const folder = resolve(joinFrom);
    const totals = join(folder, "total.json");
    if (!existsSync(totals)) throw new Error(`There are no parts to join in ${folder}`);
    const { total } = JSON.parse(readFileSync(totals, "utf8"));
    const read = (phase, key) => {
      const file = fileOf(folder, phase, key);
      if (!existsSync(file)) {
        throw new Error(`No part left the result of ${key} (phase ${phase})`);
      }
      const saved = unpack(readFileSync(file, "utf8"));
      if (saved.main !== main || saved.tip !== tip || saved.key !== key) {
        throw new Error(`The result of ${key} (phase ${phase}) is from another run`);
      }
      return mapOutputs(saved.result, (name) => join(folder, name));
    };
    return {
      isPart: false,
      isJoin: true,
      plan: () => {},
      slices: total * SLICES_PER_PART,
      run: async (phase, units) => units.map(({ key }) => read(phase, key)),
      fromEachPart: (phase) =>
        Array.from({ length: total }, (_, i) => read(phase, partKey(i + 1, total))),
    };
  }

  if (requestedPart === undefined) {
    return {
      isPart: false,
      isJoin: false,
      plan: () => {},
      slices: 1,
      run: (_phase, units, { maximum }) =>
        inParallel(
          units.map((u) => u.start),
          maximum,
        ),
    };
  }

  const { part, total } = readPart(requestedPart);
  const folder = resolve(leaveIn);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "total.json"), JSON.stringify({ total }));
  const loads = new Array(total).fill(0);
  /** The phases handed out before their turn: phase → the part of each unit. */
  const planned = new Map();
  const save = (phase, key, result) => {
    const file = fileOf(folder, phase, key);
    const outputs = mapOutputs(result, (output) => {
      const name = `${basename(file, ".json")}-${basename(output)}`;
      if (existsSync(output)) cpSync(output, join(folder, name));
      return name;
    });
    writeFileSync(file, pack({ main, tip, key, result: outputs }));
  };
  return {
    isPart: true,
    isJoin: false,
    slices: total * SLICES_PER_PART,
    leave: (phase, value) => save(phase, partKey(part, total), value),
    plan: (phase, units) => planned.set(phase, assign(units, loads)),
    run: async (phase, units, { maximum, empty }) => {
      const owners = planned.get(phase) ?? assign(units, loads);
      const mine = units.map((_, i) => owners[i] === part - 1);
      console.log(`  Part ${part} of ${total}: ${mine.filter(Boolean).length} of ${units.length}`);
      return inParallel(
        units.map((unit, i) => async () => {
          if (!mine[i]) return empty();
          const startedAt = Date.now();
          const result = await unit.start();
          save(phase, unit.key, result);
          const took = Math.round((Date.now() - startedAt) / 1000);
          console.log(`  ${unit.key}: ${took} s\n    expected: ${Math.round(unit.weight)} s`);
          return result;
        }),
        maximum,
      );
    },
  };
}

/** One package cut in slices reads as one run: any problem of a slice is a problem of the package. */
export function joinSlices(runs) {
  if (runs.length === 1) return runs[0];
  const problems = runs.map((r) => r.problem).filter((p) => p !== null);
  const stopped = runs.find((r) => r.notFinished);
  return {
    tests: runs.flatMap((r) => r.tests),
    failedFiles: runs.flatMap((r) => r.failedFiles),
    switchedOff: runs.flatMap((r) => r.switchedOff),
    outputs: runs.flatMap((r) => r.outputs),
    problem: problems.length === 0 ? null : problems.join("\n"),
    ...(stopped ? { notFinished: stopped.notFinished } : {}),
    ...(runs.some((r) => r.withoutReport) ? { withoutReport: true } : {}),
    ...(runs.some((r) => r.unexplained) ? { unexplained: true } : {}),
  };
}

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
 * Seconds that a package or a script test takes where its size says little, measured in CI on 2026-12-29.
 * They only balance the parts: an old number makes one part longer, it never leaves anything out.
 */
const SECONDS = {
  "apps/web": 650,
  "packages/connector-mysql": 95,
  "packages/connector-sqlserver": 70,
  "packages/query": 70,
  "packages/source-kit": 60,
  "packages/connector-plantilla": 45,
  "packages/connector-postgres": 36,
  "packages/connector-online-spreadsheet": 36,
  "scripts/compuerta.test.mjs": 250,
};
/** From this many test files on, a package is cut into slices. */
export const FILES_TO_SLICE = Number(setting("COMPUERTA_ARCHIVOS_POR_TRAMO", "100"));

export const weightOfPackage = (pkg, files) => SECONDS[pkg] ?? 4 + files * 0.7;
/**
 * How many slices for each part. vitest cuts by number of files, so one slice can take four times as
 * long as another: with two per part, the heavy ones are spread out.
 */
const SLICES_PER_PART = 2;

/** With one process per core keeping the machine busy, a run takes about three times as long. */
export const TIMES_UNDER_LOAD = 3;

export const weightOfScript = (file, bytes) => SECONDS[file] ?? 1 + bytes / 2500;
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
    run: async (phase, units, { maximum, empty }) => {
      const owners = assign(units, loads);
      const mine = units.map((_, i) => owners[i] === part - 1);
      console.log(`  Part ${part} of ${total}: ${mine.filter(Boolean).length} of ${units.length}`);
      return inParallel(
        units.map((unit, i) => async () => {
          if (!mine[i]) return empty();
          const startedAt = Date.now();
          const result = await unit.start();
          save(phase, unit.key, result);
          console.log(`  ${unit.key}: ${Math.round((Date.now() - startedAt) / 1000)} s`);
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

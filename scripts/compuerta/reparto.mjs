// Splits the long work of the test gate across several machines (ADR 0301).
//
// The gate has three ways to run, and the rules it judges with are the same in all of them:
//   - whole (default, and the only one on a developer's machine): it runs everything and judges;
//   - `--parte k/n --dejar-en <folder>`: it runs only its share of the units and leaves each result
//     in the folder. It does not judge anything;
//   - `--juntar <folder>`: it reads the results of the n parts instead of running those units, runs
//     the rest and judges.
//
// A unit is the smallest piece that is handed out: the list of a package, the run of a package (or a
// slice of it, if it is very large) or one node:test file. Every machine works out the same split,
// because it only depends on the two revisions. A result that is missing, or that belongs to other
// revisions, is an error: the gate never takes for granted something that nobody ran.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { ajuste, enParalelo } from "./ejecutar.mjs";

/**
 * Seconds that a package takes where the number of files says little, measured in CI on 2026-12-29.
 * They only balance the parts: an old number makes one part longer, it never leaves anything out.
 */
const SECONDS = {
  "apps/web": 650,
  "packages/connector-mysql": 155,
  "packages/connector-sqlserver": 70,
  "packages/query": 70,
  "packages/source-kit": 60,
  "packages/connector-plantilla": 45,
  "packages/connector-postgres": 36,
  "packages/connector-online-spreadsheet": 36,
};
/** From this many test files on, a package is cut into slices, one per part. */
export const FILES_TO_SLICE = Number(ajuste("COMPUERTA_ARCHIVOS_POR_TRAMO", "100"));

export const weightOfPackage = (paquete, files) => SECONDS[paquete] ?? 4 + files * 0.7;
export const weightOfList = (files) => 3 + files * 0.35;

/** Hands out the units: the heaviest first, each to the part with the least work so far. */
export function assign(units, loads) {
  const byWeight = units
    .map((unit, i) => ({ i, clave: unit.clave, peso: unit.peso }))
    .sort((a, b) => b.peso - a.peso || (a.clave < b.clave ? -1 : 1));
  const owners = new Array(units.length);
  for (const { i, peso } of byWeight) {
    const part = loads.indexOf(Math.min(...loads));
    owners[i] = part;
    loads[part] += peso;
  }
  return owners;
}

function readPart(text) {
  const found = /^(\d+)\/(\d+)$/.exec(text);
  const [part, total] = found === null ? [0, 0] : [Number(found[1]), Number(found[2])];
  if (part < 1 || part > total) throw new Error(`--parte va como k/n, con k de 1 a n: ${text}`);
  return { part, total };
}

const fileOf = (folder, fase, clave) =>
  join(folder, `${fase}-${createHash("sha256").update(clave).digest("hex").slice(0, 24)}.json`);

/** JSON with sets: the list of a package travels as one. */
const pack = (value) =>
  JSON.stringify(value, (_key, v) => (v instanceof Set ? { __set: [...v] } : v));
const unpack = (text) =>
  JSON.parse(text, (_key, v) => (Array.isArray(v?.__set) ? new Set(v.__set) : v));

/** The output files of a run (`salidas` of vitest, `archivos[].salida` of node:test), renamed. */
function mapOutputs(result, change) {
  if (Array.isArray(result.salidas)) return { ...result, salidas: result.salidas.map(change) };
  if (Array.isArray(result.archivos)) {
    return {
      ...result,
      archivos: result.archivos.map((a) => ({ ...a, salida: a.salida && change(a.salida) })),
    };
  }
  return result;
}

export function createSplit(opciones, { main, punta }) {
  const { parte, juntar } = opciones;
  const dejarEn = opciones["dejar-en"];
  if (parte !== undefined && juntar !== undefined) {
    throw new Error("--parte y --juntar no van juntos");
  }
  if ((parte === undefined) !== (dejarEn === undefined)) {
    throw new Error("--parte y --dejar-en van siempre juntos");
  }

  if (juntar !== undefined) {
    const folder = resolve(juntar);
    const totals = join(folder, "total.json");
    if (!existsSync(totals)) throw new Error(`No hay partes que juntar en ${folder}`);
    const { total } = JSON.parse(readFileSync(totals, "utf8"));
    const read = (fase, clave) => {
      const file = fileOf(folder, fase, clave);
      if (!existsSync(file)) {
        throw new Error(`Ninguna parte dejó el resultado de ${clave} (fase ${fase})`);
      }
      const saved = unpack(readFileSync(file, "utf8"));
      if (saved.main !== main || saved.punta !== punta || saved.clave !== clave) {
        throw new Error(`El resultado de ${clave} (fase ${fase}) es de otra corrida`);
      }
      return mapOutputs(saved.result, (name) => join(folder, name));
    };
    return {
      isPart: false,
      slices: total,
      run: async (fase, units) => units.map(({ clave }) => read(fase, clave)),
    };
  }

  if (parte === undefined) {
    return {
      isPart: false,
      slices: 1,
      run: (_fase, units, { maximo }) =>
        enParalelo(
          units.map((u) => u.correr),
          maximo,
        ),
    };
  }

  const { part, total } = readPart(parte);
  const folder = resolve(dejarEn);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "total.json"), JSON.stringify({ total }));
  const loads = new Array(total).fill(0);
  const save = (fase, clave, result) => {
    const file = fileOf(folder, fase, clave);
    const outputs = mapOutputs(result, (output) => {
      const name = `${basename(file, ".json")}-${basename(output)}`;
      if (existsSync(output)) cpSync(output, join(folder, name));
      return name;
    });
    writeFileSync(file, pack({ main, punta, clave, result: outputs }));
  };
  return {
    isPart: true,
    slices: total,
    run: async (fase, units, { maximo, empty }) => {
      const owners = assign(units, loads);
      const mine = units.map((_, i) => owners[i] === part - 1);
      console.log(`  Parte ${part} de ${total}: ${mine.filter(Boolean).length} de ${units.length}`);
      return enParalelo(
        units.map((unit, i) => async () => {
          if (!mine[i]) return empty();
          const start = Date.now();
          const result = await unit.correr();
          save(fase, unit.clave, result);
          console.log(`  ${unit.clave}: ${Math.round((Date.now() - start) / 1000)} s`);
          return result;
        }),
        maximo,
      );
    },
  };
}

/** One package cut in slices reads as one run: any problem of a slice is a problem of the package. */
export function joinSlices(runs) {
  if (runs.length === 1) return runs[0];
  const problems = runs.map((r) => r.problema).filter((p) => p !== null);
  const stopped = runs.find((r) => r.noTermino);
  return {
    pruebas: runs.flatMap((r) => r.pruebas),
    archivosFallidos: runs.flatMap((r) => r.archivosFallidos),
    apagadas: runs.flatMap((r) => r.apagadas),
    salidas: runs.flatMap((r) => r.salidas),
    problema: problems.length === 0 ? null : problems.join("\n"),
    ...(stopped ? { noTermino: stopped.noTermino } : {}),
    ...(runs.some((r) => r.sinInforme) ? { sinInforme: true } : {}),
    ...(runs.some((r) => r.sinExplicacion) ? { sinExplicacion: true } : {}),
  };
}

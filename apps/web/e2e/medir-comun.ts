/**
 * Common pieces of the measurements of the F1 bar (task 21, ADR 0124): `medir-vara-f1.ts` (the built
 * app, over HTTP and with the browser) and `medir-motor.ts` (the engine, in process). They are not
 * tests: they say how long something takes and assert nothing about the clock.
 *
 * Everything measured goes on its own database and its own port, never on those of the walkthroughs
 * (`env.ts`): a measurement cannot step on a walkthrough or on another thread.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { arch, cpus, freemem, loadavg, platform, release, totalmem } from "node:os";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";

/** The percentile `p` (1 to 100) by nearest rank, the same as `medir-vara.ts` (F0). */
export function percentil(valores: readonly number[], p: number): number {
  const orden = [...valores].sort((a, b) => a - b);
  const indice = Math.min(orden.length - 1, Math.ceil((p / 100) * orden.length) - 1);
  return orden[Math.max(0, indice)] ?? 0;
}

/** The median of several figures (that of the runs is taken from the 95th percentiles of each). */
export function mediana(valores: readonly number[]): number {
  return percentil(valores, 50);
}

export const ms = (n: number): string => `${n.toFixed(1)} ms`;

/** How many times each whole measurement is repeated; the figure noted is the median of the p95s. */
export function corridas(): number {
  const pedidas = Number(process.env.MEDIR_CORRIDAS ?? "3");
  return Number.isInteger(pedidas) && pedidas >= 1 ? pedidas : 3;
}

export async function esperar(url: string, limiteMs: number): Promise<void> {
  const desde = Date.now();
  while (Date.now() - desde < limiteMs) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`La app no respondió en ${limiteMs} ms`);
}

/** Asks for an address and returns how long the whole response took to arrive, in milliseconds. */
export async function tiempo(
  url: string,
  cabeceras: Record<string, string>,
  cuerpo?: unknown,
): Promise<number> {
  const inicio = performance.now();
  const r = await fetch(url, {
    method: cuerpo === undefined ? "GET" : "POST",
    headers:
      cuerpo === undefined ? cabeceras : { ...cabeceras, "content-type": "application/json" },
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    redirect: "manual",
  });
  await r.arrayBuffer();
  if (r.status !== 200) throw new Error(`${url} respondió ${r.status}`);
  return performance.now() - inicio;
}

/**
 * A free port asked of the system: never a fixed one, so two measurements at once do not collide.
 */
export function puertoLibre(): Promise<number> {
  return new Promise((resolve, reject) => {
    const servidor = createServer();
    servidor.once("error", reject);
    servidor.listen(0, "127.0.0.1", () => {
      const direccion = servidor.address();
      const puerto = typeof direccion === "object" && direccion !== null ? direccion.port : 0;
      servidor.close(() => (puerto > 0 ? resolve(puerto) : reject(new Error("sin puerto libre"))));
    });
  });
}

/** A database or account name that does not repeat between runs or between threads. */
export function nombreUnico(prefijo: string): string {
  return `${prefijo}_${process.pid}_${Date.now().toString(36)}`;
}

export function direccionDe(base: string): string {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${base}`;
  return url.toString();
}

/** Creates a new database with the migrations applied. Returns its address and how to drop it. */
export async function baseNueva(
  nombre: string,
): Promise<{ url: string; borrar: () => Promise<void> }> {
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const id = sql.identifier(nombre);
    await admin.execute(sql`drop database if exists ${id} with (force)`);
    await admin.execute(sql`create database ${id}`);
  } finally {
    await closeDatabase(admin);
  }
  const url = direccionDe(nombre);
  const fresca = createDatabase(url, { poolMax: 2 });
  try {
    await runMigrations(fresca);
  } finally {
    await closeDatabase(fresca);
  }
  return {
    url,
    borrar: async () => {
      const otra = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
      try {
        await otra.execute(sql`drop database if exists ${sql.identifier(nombre)} with (force)`);
      } finally {
        await closeDatabase(otra);
      }
    },
  };
}

function git(...args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return "desconocida";
  }
}

/**
 * A fixed job (summarizing 4 MB of text 8 times), timed 15 times: the median, in milliseconds, is the
 * machine index at that moment. It measures what the load of other processes takes from this one: the
 * same figure in two measurements says the machine performed the same; double, that it performed half.
 */
export function indiceDeLaMaquina(): number {
  const bloque = Buffer.alloc(4 * 2 ** 20, "mixto");
  const tiempos: number[] = [];
  for (let i = 0; i < 15; i += 1) {
    const inicio = performance.now();
    for (let j = 0; j < 8; j += 1) createHash("sha256").update(bloque).digest("hex");
    tiempos.push(performance.now() - inicio);
  }
  return mediana(tiempos);
}

export interface Maquina {
  readonly cargaAlInicio: number;
  readonly indiceAlInicio: number;
  readonly texto: string;
}

/**
 * What is needed to repeat or to doubt a figure: the machine, the Node version, the revision of
 * main it was measured on and the load the machine had. A measurement made with the machine busy is
 * worth little: the one-minute load is noted at the start and at the end.
 */
export function describirMaquina(): Maquina {
  const procesador = cpus();
  const nucleos = procesador.length;
  const carga = loadavg()[0] ?? 0;
  const indice = indiceDeLaMaquina();
  const sucio = git("status", "--porcelain").length > 0 ? " (con cambios sin guardar)" : "";
  return {
    cargaAlInicio: carga,
    indiceAlInicio: indice,
    texto: [
      `Fecha: ${new Date().toISOString().slice(0, 10)}`,
      `Revisión: ${git("rev-parse", "--short", "HEAD")}${sucio}; main en ${git("rev-parse", "--short", "origin/main")}`,
      `Equipo: ${platform()} ${release()} ${arch()}, ${nucleos} núcleos (${procesador[0]?.model ?? "?"}), ${(totalmem() / 2 ** 30).toFixed(0)} GB de memoria, ${(freemem() / 2 ** 30).toFixed(1)} GB libres`,
      `Node ${process.version}`,
      `Carga del equipo al empezar (promedio de 1 minuto): ${carga.toFixed(2)} con ${nucleos} núcleos`,
      `Índice de la máquina al empezar (un trabajo fijo, menos es mejor): ${indice.toFixed(1)} ms`,
    ].join("\n"),
  };
}

/**
 * Text that says what state the machine was in: the load and the machine index at the end. If the load
 * passed half the cores or the index changed more than half between start and end, it warns that the
 * figures are indicative: there was other work on the machine and they have to be repeated.
 */
export function avisoDeCarga(maquina: Maquina): string {
  const nucleos = cpus().length;
  const fin = loadavg()[0] ?? 0;
  const indiceFin = indiceDeLaMaquina();
  const cambio = indiceFin / maquina.indiceAlInicio;
  const alta = Math.max(maquina.cargaAlInicio, fin) > nucleos / 2;
  const cambió = cambio > 1.5 || cambio < 1 / 1.5;
  const estado =
    alta || cambió
      ? `ATENCIÓN: ${alta ? "la carga pasó de la mitad de los núcleos" : "el índice de la máquina cambió más de la mitad"}; hubo otro trabajo en el equipo y las cifras son orientativas. Repetir dentro del turno cuando esté quieto.`
      : "La carga se mantuvo por debajo de la mitad de los núcleos y el índice no cambió más de la mitad.";
  return `Carga del equipo al terminar: ${fin.toFixed(2)}. Índice de la máquina al terminar: ${indiceFin.toFixed(1)} ms. ${estado}`;
}

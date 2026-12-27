/**
 * Piezas comunes de las mediciones de la vara de F1 (tarea 21, ADR 0124): `medir-vara-f1.ts` (la app
 * construida, por HTTP y con el navegador) y `medir-motor.ts` (el motor, en proceso). No son pruebas:
 * dicen cuánto tarda algo y no afirman nada sobre el reloj.
 *
 * Todo lo que se mide va en su propia base y en su propio puerto, nunca en los de los recorridos
 * (`env.ts`): una medición no puede pisar un recorrido ni a otro hilo.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { arch, cpus, freemem, loadavg, platform, release, totalmem } from "node:os";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";

/** El percentil `p` (1 a 100) por rango más cercano, el mismo de `medir-vara.ts` (F0). */
export function percentil(valores: readonly number[], p: number): number {
  const orden = [...valores].sort((a, b) => a - b);
  const indice = Math.min(orden.length - 1, Math.ceil((p / 100) * orden.length) - 1);
  return orden[Math.max(0, indice)] ?? 0;
}

/** La mediana de varias cifras (la de las corridas se saca de los percentiles 95 de cada una). */
export function mediana(valores: readonly number[]): number {
  return percentil(valores, 50);
}

export const ms = (n: number): string => `${n.toFixed(1)} ms`;

/** Cuántas veces se repite cada medición completa; la cifra que se anota es la mediana de los p95. */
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
      // Todavía no escucha.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`La app no respondió en ${limiteMs} ms`);
}

/** Pide una dirección y devuelve cuánto tardó en llegar la respuesta entera, en milisegundos. */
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

/** Un puerto libre que pide el sistema: nunca uno fijo, y así dos mediciones a la vez no chocan. */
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

/** Un nombre de base o de cuenta que no se repite entre corridas ni entre hilos. */
export function nombreUnico(prefijo: string): string {
  return `${prefijo}_${process.pid}_${Date.now().toString(36)}`;
}

export function direccionDe(base: string): string {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${base}`;
  return url.toString();
}

/** Crea una base nueva con las migraciones aplicadas. Devuelve su dirección y cómo borrarla. */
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
 * Un trabajo fijo (resumir 4 MB de texto 8 veces), cronometrado 15 veces: la mediana, en milisegundos,
 * es el índice de la máquina en ese momento. Mide lo que la carga de otros procesos le quita a este: la
 * misma cifra en dos mediciones dice que el equipo rendía igual; el doble, que rendía la mitad.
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
 * Lo que hace falta para repetir o para dudar de una cifra: la máquina, la versión de Node, la
 * revisión de main sobre la que se midió y la carga que tenía el equipo. Una medición hecha con el
 * equipo ocupado vale poco: la carga de un minuto se anota al empezar y al terminar.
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
 * Texto que dice en qué estado estaba el equipo: la carga y el índice de la máquina al terminar. Si la
 * carga pasó de la mitad de los núcleos o el índice cambió más de la mitad entre el comienzo y el final,
 * avisa que las cifras son orientativas: hubo otro trabajo en el equipo y hay que repetirlas.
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

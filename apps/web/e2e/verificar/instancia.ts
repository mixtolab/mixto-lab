/**
 * What the verification instance of this copy of the repo is (ADR 0148): its names, its noted
 * state, how the process that started is recognized and the fingerprint of the sources it was built
 * with.
 *
 * Three rules govern here. What is created is noted **before** creating it, so that `limpiar` can
 * undo a start cut halfway. What is launched carries the instance's mark, because its number cannot
 * be noted earlier. And a process is recognized by its number **and** its start time, because a
 * number alone repeats.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\/$/, "");

/**
 * The version of the state file. If its shape changes, it goes up and its conversion is written.
 */
export const ESQUEMA_DEL_ESTADO = 1;
const PLAZO_PARA_TERMINAR = 10_000;

export interface Identidad {
  pid: number;
  /** The start time `ps` says. */
  inicio: string;
}

export interface Estado {
  esquema: typeof ESQUEMA_DEL_ESTADO;
  copia: string;
  puerto: number;
  /** The port of the copy's Postgres. */
  puertoDePostgres: string;
  /** The instance database. Null while it is not certain that it belongs to this instance. */
  base: string | null;
  /** The account and schema of the made-up source, if it was created. */
  fuente: string | null;
  /** The instance's temporary folder: app files, server log and sessions. */
  temporal: string;
  /** Where the evidence is left. `limpiar` does not touch it. */
  evidencia: string;
  commit: string;
  huella: string;
  buildId: string;
  servidor: Identidad | null;
  lista: boolean;
}

/**
 * The short name of a copy: that of its folder plus a piece of the whole path, because two copies
 * may have folders with the same name.
 */
export function nombreDeCopia(raiz: string): string {
  const carpeta = basename(raiz)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 24);
  return `${carpeta}_${createHash("sha256").update(raiz).digest("hex").slice(0, 8)}`;
}

export const nombreDeBase = (raiz: string) => `mixto_verificar_${nombreDeCopia(raiz)}`;
export const nombreDeFuente = (raiz: string) => `verificar_${nombreDeCopia(raiz)}`;

export function carpetaDelEstado(raiz: string): string {
  const padre = process.env.MIXTO_VERIFICAR_DIR ?? join(homedir(), ".mixto", "verificar");
  return join(padre, nombreDeCopia(raiz));
}

const archivoDelEstado = (raiz: string) => join(carpetaDelEstado(raiz), "estado.json");

export function leerEstado(raiz: string): Estado | null {
  const archivo = archivoDelEstado(raiz);
  if (!existsSync(archivo)) return null;
  const leido: unknown = JSON.parse(readFileSync(archivo, "utf8"));
  if (!esEstado(leido)) {
    throw new Error(
      `${archivo} no es un estado de la versión ${ESQUEMA_DEL_ESTADO}: no se toca. Míralo a mano.`,
    );
  }
  return leido;
}

export function esEstado(valor: unknown): valor is Estado {
  if (typeof valor !== "object" || valor === null) return false;
  const campo = (nombre: string): unknown => Reflect.get(valor, nombre);
  const textos = ["copia", "puertoDePostgres", "temporal", "evidencia", "commit", "huella"];
  const servidor = campo("servidor");
  return (
    campo("esquema") === ESQUEMA_DEL_ESTADO &&
    [...textos, "buildId"].every((nombre) => typeof campo(nombre) === "string") &&
    typeof campo("puerto") === "number" &&
    typeof campo("lista") === "boolean" &&
    ["base", "fuente"].every((n) => campo(n) === null || typeof campo(n) === "string") &&
    (servidor === null ||
      (typeof servidor === "object" &&
        typeof Reflect.get(servidor, "pid") === "number" &&
        typeof Reflect.get(servidor, "inicio") === "string"))
  );
}

/** It is written whole to one side and renamed: it is never left halfway. */
export function anotarEstado(raiz: string, estado: Estado): void {
  mkdirSync(carpetaDelEstado(raiz), { recursive: true });
  const archivo = archivoDelEstado(raiz);
  const borrador = `${archivo}.${process.pid}.tmp`;
  writeFileSync(borrador, `${JSON.stringify(estado, null, 2)}\n`);
  renameSync(borrador, archivo);
}

export function borrarEstado(raiz: string): void {
  rmSync(archivoDelEstado(raiz), { force: true });
}

/** What a read-only command says, or empty if it ends with an error (it found nothing). */
function preguntar(orden: string, argumentos: string[], entorno?: NodeJS.ProcessEnv): string {
  try {
    return execFileSync(orden, argumentos, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 20_000,
      env: entorno ?? process.env,
    }).trim();
  } catch (error) {
    // Without `status` the command did not run (it does not exist, or passed its deadline): that is
    // not "there is nothing".
    if (typeof error === "object" && error !== null && Reflect.get(error, "status") === 1) {
      return "";
    }
    throw error;
  }
}

/**
 * The start time of a process, or null if it does not exist. The zone and the language are fixed.
 */
export function inicioDe(pid: number): string | null {
  const dicho = preguntar("ps", ["-o", "lstart=", "-p", String(pid)], {
    ...process.env,
    LC_ALL: "C",
    TZ: "UTC0",
  });
  return dicho === "" ? null : dicho;
}

/**
 * Whether the noted process is still alive and is the same, not another that inherited its number.
 */
export function sigueSiendo(identidad: Identidad): boolean {
  return inicioDe(identidad.pid) === identidad.inicio;
}

export function quienEscucha(puerto: number): number[] {
  return preguntar("lsof", ["-nP", `-tiTCP:${puerto}`, "-sTCP:LISTEN"])
    .split("\n")
    .filter((linea) => linea !== "")
    .map(Number);
}

/** Whether the process has an established connection to that port. */
export function conectaAlPuerto(pid: number, puerto: number): boolean {
  const salida = preguntar("lsof", [
    "-nP",
    "-a",
    "-p",
    String(pid),
    `-iTCP:${puerto}`,
    "-sTCP:ESTABLISHED",
    "-t",
  ]);
  return salida !== "";
}

export function carpetaDeProceso(pid: number): string | null {
  const salida = preguntar("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  return (
    salida
      .split("\n")
      .find((linea) => linea.startsWith("n"))
      ?.slice(1) ?? null
  );
}

/**
 * Who listens on the instance port and could be its server: those that run from the copy's app, and
 * those that do not let one see where they run from. One that runs in another folder took the port
 * afterwards and has nothing to do with it. While there is any nothing is deleted, whatever the
 * noted number says.
 */
export function quienPodriaSerElServidor(puerto: number, copia: string): number[] {
  const app = join(realpathSync(copia), "apps", "web");
  return quienEscucha(puerto).filter((pid) => {
    const carpeta = carpetaDeProceso(pid);
    return carpeta === null || carpeta === app || carpeta.startsWith(`${app}/`);
  });
}

/**
 * The instance's mark: a file of its temporary folder, which is different at each start and is
 * noted before launching anything. The server inherits it open for writing from birth, so it can be
 * found even if whoever launched it died without noting its number. It does not depend on its
 * arguments or its title, which the server changes.
 */
export const MARCA = "marca-del-servidor";

export function lanzarServidor(
  temporal: string,
  argumentos: readonly string[],
  opciones: { cwd: string; env: NodeJS.ProcessEnv },
): ChildProcess {
  const registro = openSync(join(temporal, "servidor.log"), "a");
  const marca = openSync(join(temporal, MARCA), "a");
  try {
    const hijo = spawn(process.execPath, [...argumentos], {
      ...opciones,
      // Loose: it keeps running when the command ends.
      detached: true,
      // The fourth is the mark: nobody uses it, it only stays open while the process lives.
      stdio: ["ignore", registro, registro, marca],
    });
    hijo.unref();
    return hijo;
  } finally {
    closeSync(registro);
    closeSync(marca);
  }
}

/** Who has the mark open for writing. Whoever only reads it is not a server. */
function conLaMarca(temporal: string): number[] {
  const marca = join(temporal, MARCA);
  // It is created before launching: without it nothing was launched.
  if (!existsSync(marca)) return [];
  const pids = new Set<number>();
  let pid = 0;
  for (const linea of preguntar("lsof", ["-nP", "-Fpa", "--", marca]).split("\n")) {
    if (linea.startsWith("p")) pid = Number(linea.slice(1));
    else if ((linea === "aw" || linea === "au") && pid !== process.pid) pids.add(pid);
  }
  return [...pids];
}

/** The processes this instance started that are still alive, each with its start time. */
export function losArrancados(temporal: string): Identidad[] {
  const vistos = conLaMarca(temporal).flatMap((pid) => {
    const inicio = inicioDe(pid);
    return inicio === null ? [] : [{ pid, inicio }];
  });
  // It is looked at again: the noted time has to be of one that still has the mark, not of another
  // that inherited its number between the two questions.
  const siguen = new Set(conLaMarca(temporal));
  return vistos.filter(({ pid }) => siguen.has(pid));
}

/** Stops a process by its number, only while it is still the same. */
async function detener(proceso: Identidad, decir: (texto: string) => void): Promise<void> {
  for (const senal of ["SIGTERM", "SIGKILL"] as const) {
    if (!sigueSiendo(proceso)) return;
    process.kill(proceso.pid, senal);
    const hasta = performance.now() + PLAZO_PARA_TERMINAR;
    while (performance.now() < hasta) {
      if (!sigueSiendo(proceso)) {
        decir(`servidor detenido (pid ${proceso.pid}, ${senal})`);
        return;
      }
      await esperar(200);
    }
  }
  throw new Error(`el pid ${proceso.pid} no terminó: el estado queda para volver a \`limpiar\``);
}

/**
 * The part of `limpiar` that touches processes, and the first thing it does: it stops those that
 * have the instance's mark, whether or not their number was noted, and no other. Afterwards it
 * checks: if any is left, or one of the app without the mark listens on its port, it fails and
 * nothing is deleted.
 */
export async function detenerLoArrancado(
  instancia: Pick<Estado, "temporal" | "puerto" | "copia">,
  decir: (texto: string) => void,
): Promise<void> {
  for (const proceso of losArrancados(instancia.temporal)) await detener(proceso, decir);
  const quedan = losArrancados(instancia.temporal).map(({ pid }) => pid);
  if (quedan.length > 0)
    throw new Error(`siguen vivos los pid ${quedan.join(", ")}: no borro nada`);
  const sospechosos = quienPodriaSerElServidor(instancia.puerto, instancia.copia);
  if (sospechosos.length > 0) {
    throw new Error(
      `en el puerto ${instancia.puerto} escucha el pid ${sospechosos.join(", ")}, que podría ser esta instancia y no tiene su marca: no lo toco ni borro nada. Míralo y, si es tuyo, deténlo tú`,
    );
  }
}

export function git(raiz: string, ...argumentos: string[]): string {
  return execFileSync("git", ["-C", raiz, ...argumentos], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** What decides what ends up in the built app. The walkthroughs and tests do not count. */
const FUENTES = [
  "apps",
  "packages",
  "scripts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  "turbo.json",
  "tsconfig.base.json",
];
const NO_ENTRA = /^apps\/web\/e2e\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/**
 * The fingerprint of the copy's sources, with what is not yet in a commit: it changes if any file
 * that goes into the app changes. What git ignores (what is generated) does not count.
 */
export function huellaDeFuentes(raiz: string): string {
  const archivos = git(
    raiz,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...FUENTES,
  )
    .split("\0")
    .filter((ruta) => ruta !== "" && !NO_ENTRA.test(ruta));
  if (archivos.length === 0) throw new Error(`no hay fuentes que mirar en ${raiz}`);
  const huella = createHash("sha256");
  for (const ruta of [...new Set(archivos)].sort()) {
    const completa = join(raiz, ruta);
    if (!existsSync(completa)) continue;
    const contenido = readFileSync(completa);
    huella.update(`${ruta}\0${contenido.length}\0`).update(contenido);
  }
  return huella.digest("hex");
}

/** The copy's branch as the name of a single folder. */
export function nombreDeRama(raiz: string): string {
  const rama = git(raiz, "rev-parse", "--abbrev-ref", "HEAD").trim();
  const nombre = rama === "HEAD" ? `sin-rama-${git(raiz, "rev-parse", "--short", "HEAD")}` : rama;
  return nombre.trim().replace(/[^\w.-]+/g, "-");
}

export function carpetaDeEvidencia(raiz: string): string {
  const padre = process.env.MIXTO_EVIDENCIA_DIR ?? join(homedir(), ".mixto", "evidencia");
  return join(padre, nombreDeRama(raiz));
}

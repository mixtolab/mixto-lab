/**
 * Qué es la instancia de verificación de esta copia del repo (ADR 0148): sus nombres, su estado
 * anotado, cómo se reconoce el proceso que arrancó y la huella de las fuentes con que se armó.
 *
 * Tres reglas mandan aquí. Lo que se crea se anota **antes** de crearlo, para que `limpiar` pueda
 * deshacer un arranque cortado a la mitad. Lo que se lanza lleva la marca de la instancia, porque
 * su número no se puede anotar antes. Y un proceso se reconoce por su número **y** su hora de
 * inicio, porque un número solo se repite.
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

/** La versión del archivo de estado. Si cambia su forma, sube y se escribe su conversión. */
export const ESQUEMA_DEL_ESTADO = 1;
const PLAZO_PARA_TERMINAR = 10_000;

export interface Identidad {
  pid: number;
  /** La hora de inicio que dice `ps`. */
  inicio: string;
}

export interface Estado {
  esquema: typeof ESQUEMA_DEL_ESTADO;
  copia: string;
  puerto: number;
  /** El puerto del Postgres de la copia. */
  puertoDePostgres: string;
  /** La base de la instancia. Nulo mientras no sea seguro que es de esta instancia. */
  base: string | null;
  /** La cuenta y el esquema de la fuente inventada, si se creó. */
  fuente: string | null;
  /** La carpeta temporal de la instancia: archivos de la app, registro del servidor y sesiones. */
  temporal: string;
  /** Dónde queda la evidencia. `limpiar` no la toca. */
  evidencia: string;
  commit: string;
  huella: string;
  buildId: string;
  servidor: Identidad | null;
  lista: boolean;
}

/**
 * El nombre corto de una copia: el de su carpeta más un trozo de la ruta entera, porque dos copias
 * pueden tener carpetas con el mismo nombre.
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

/** Se escribe entero a un costado y se cambia de nombre: nunca queda a medias. */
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

/** Lo que dice una orden de solo lectura, o vacío si termina con error (no encontró nada). */
function preguntar(orden: string, argumentos: string[], entorno?: NodeJS.ProcessEnv): string {
  try {
    return execFileSync(orden, argumentos, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 20_000,
      env: entorno ?? process.env,
    }).trim();
  } catch (error) {
    // Sin `status` la orden no corrió (no existe, o pasó de su plazo): eso no es "no hay nada".
    if (typeof error === "object" && error !== null && Reflect.get(error, "status") === 1) {
      return "";
    }
    throw error;
  }
}

/** La hora de inicio de un proceso, o nulo si no existe. La zona y el idioma van fijos. */
export function inicioDe(pid: number): string | null {
  const dicho = preguntar("ps", ["-o", "lstart=", "-p", String(pid)], {
    ...process.env,
    LC_ALL: "C",
    TZ: "UTC0",
  });
  return dicho === "" ? null : dicho;
}

/** Si el proceso anotado sigue vivo y es el mismo, no otro que heredó su número. */
export function sigueSiendo(identidad: Identidad): boolean {
  return inicioDe(identidad.pid) === identidad.inicio;
}

export function quienEscucha(puerto: number): number[] {
  return preguntar("lsof", ["-nP", `-tiTCP:${puerto}`, "-sTCP:LISTEN"])
    .split("\n")
    .filter((linea) => linea !== "")
    .map(Number);
}

/** Si el proceso tiene una conexión establecida hacia ese puerto. */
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
 * Quién escucha en el puerto de la instancia y podría ser su servidor: los que corren desde la app
 * de la copia, y los que no dejan ver desde dónde corren. Uno que corre en otra carpeta tomó el
 * puerto después y no tiene que ver. Mientras haya alguno no se borra nada, diga lo que diga el
 * número anotado.
 */
export function quienPodriaSerElServidor(puerto: number, copia: string): number[] {
  const app = join(realpathSync(copia), "apps", "web");
  return quienEscucha(puerto).filter((pid) => {
    const carpeta = carpetaDeProceso(pid);
    return carpeta === null || carpeta === app || carpeta.startsWith(`${app}/`);
  });
}

/**
 * La marca de la instancia: un archivo de su carpeta temporal, que es distinta en cada arranque y
 * está anotada antes de lanzar nada. El servidor la hereda abierta para escribir desde que nace,
 * así que se lo puede encontrar aunque quien lo lanzó haya muerto sin anotar su número. No
 * depende de sus argumentos ni de su título, que el servidor cambia.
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
      // Suelto: sigue andando cuando la orden termina.
      detached: true,
      // El cuarto es la marca: nadie la usa, solo queda abierta mientras el proceso viva.
      stdio: ["ignore", registro, registro, marca],
    });
    hijo.unref();
    return hijo;
  } finally {
    closeSync(registro);
    closeSync(marca);
  }
}

/** Quiénes tienen la marca abierta para escribir. Quien solo la lee no es un servidor. */
function conLaMarca(temporal: string): number[] {
  const marca = join(temporal, MARCA);
  // Se crea antes de lanzar: sin ella no se lanzó nada.
  if (!existsSync(marca)) return [];
  const pids = new Set<number>();
  let pid = 0;
  for (const linea of preguntar("lsof", ["-nP", "-Fpa", "--", marca]).split("\n")) {
    if (linea.startsWith("p")) pid = Number(linea.slice(1));
    else if ((linea === "aw" || linea === "au") && pid !== process.pid) pids.add(pid);
  }
  return [...pids];
}

/** Los procesos que arrancó esta instancia y siguen vivos, cada uno con su hora de inicio. */
export function losArrancados(temporal: string): Identidad[] {
  const vistos = conLaMarca(temporal).flatMap((pid) => {
    const inicio = inicioDe(pid);
    return inicio === null ? [] : [{ pid, inicio }];
  });
  // Se vuelve a mirar: la hora anotada tiene que ser de uno que todavía tiene la marca, no de
  // otro que heredó su número entre las dos preguntas.
  const siguen = new Set(conLaMarca(temporal));
  return vistos.filter(({ pid }) => siguen.has(pid));
}

/** Detiene un proceso por su número, solo mientras siga siendo el mismo. */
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
 * La parte de `limpiar` que toca procesos, y lo primero que hace: detiene los que tienen la marca
 * de la instancia, haya quedado o no anotado su número, y ningún otro. Después se comprueba: si
 * queda alguno, o escucha en su puerto uno de la app que no tiene la marca, falla y no se borra
 * nada.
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

/** Lo que decide qué queda en la app armada. Los recorridos y las pruebas no entran. */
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
 * La huella de las fuentes de la copia, con lo que todavía no está en un commit: cambia si cambia
 * cualquier archivo que entra en la app. Lo que git ignora (lo generado) no cuenta.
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

/** La rama de la copia como nombre de una sola carpeta. */
export function nombreDeRama(raiz: string): string {
  const rama = git(raiz, "rev-parse", "--abbrev-ref", "HEAD").trim();
  const nombre = rama === "HEAD" ? `sin-rama-${git(raiz, "rev-parse", "--short", "HEAD")}` : rama;
  return nombre.trim().replace(/[^\w.-]+/g, "-");
}

export function carpetaDeEvidencia(raiz: string): string {
  const padre = process.env.MIXTO_EVIDENCIA_DIR ?? join(homedir(), ".mixto", "evidencia");
  return join(padre, nombreDeRama(raiz));
}

// Los árboles de trabajo de la compuerta (ADR 0119). Todos salen de objetos de git, nunca del
// disco del PR, y viven en una carpeta temporal que la compuerta crea y borra.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ajuste, correr } from "./ejecutar.mjs";
import { carpetaDePaquete, esDelLadoDePruebas } from "./lado-de-pruebas.mjs";

/** Las rutas de archivos de una carpeta, sin entrar a `node_modules`. */
export function listar(raiz, dir = "") {
  const rutas = [];
  for (const entrada of readdirSync(join(raiz, dir), { withFileTypes: true })) {
    if (entrada.name === "node_modules" || entrada.name === ".git") continue;
    const ruta = dir === "" ? entrada.name : `${dir}/${entrada.name}`;
    if (entrada.isDirectory()) rutas.push(...listar(raiz, ruta));
    else rutas.push(ruta);
  }
  return rutas;
}

/**
 * Deja el lado de las pruebas de `destino` exactamente como está en `origen`: borra lo que el
 * destino tiene de ese lado y el origen no, y copia lo del origen. Lo de las carpetas de paquete de
 * `fuera` no se toca: así el árbol de main recibe solo las pruebas del PR que main puede correr, y
 * no una carpeta de un paquete que main no tiene, a medias, que el paso previo de otro paquete
 * recorre.
 */
export function superponerLadoDePruebas(destino, origen, fuera = new Set()) {
  reponerDeMain(
    destino,
    origen,
    (ruta) => esDelLadoDePruebas(ruta) && !fuera.has(carpetaDePaquete(ruta)),
  );
}

/**
 * Deja en `destino` los archivos que cumplen `cuales` exactamente como están en `origen`: borra los
 * que el destino tiene y el origen no, y copia los del origen.
 */
export function reponerDeMain(destino, origen, cuales) {
  const delOrigen = listar(origen).filter(cuales);
  const permitidas = new Set(delOrigen);
  for (const ruta of listar(destino).filter(cuales)) {
    if (!permitidas.has(ruta)) rmSync(join(destino, ruta), { force: true });
  }
  for (const ruta of delOrigen) {
    mkdirSync(dirname(join(destino, ruta)), { recursive: true });
    cpSync(join(origen, ruta), join(destino, ruta), { verbatimSymlinks: true });
  }
}

/** Copia un árbol extraído a otro lugar (todavía sin `node_modules`, así que es barata). */
export function copiarArbol(origen, destino) {
  cpSync(origen, destino, { recursive: true, verbatimSymlinks: true });
}

/**
 * Le pone a un árbol una historia de git de un solo commit. Algunas pruebas piden a git los archivos
 * del repo (`git ls-files`), y un árbol sacado con `git archive` no trae `.git`.
 */
export async function iniciarGit(arbol, env) {
  const orden =
    "git init -q && git add -A && git -c user.name=compuerta -c user.email=compuerta@example.invalid commit -q -m arbol --no-gpg-sign";
  const r = await correr("sh", ["-c", orden], { cwd: arbol, env, limiteMs: 5 * 60 * 1000 });
  return r.codigo === 0
    ? null
    : `No se pudo iniciar git en el árbol de trabajo:\n${r.salida.slice(-800)}`;
}

/** Guarda en la historia de git del árbol lo que cambió después de iniciarla. */
export async function guardarGit(arbol, env) {
  const orden =
    "git add -A && git -c user.name=compuerta -c user.email=compuerta@example.invalid commit -q --allow-empty -m pruebas --no-gpg-sign";
  const r = await correr("sh", ["-c", orden], { cwd: arbol, env, limiteMs: 5 * 60 * 1000 });
  return r.codigo === 0
    ? null
    : `No se pudo guardar en git el árbol de trabajo:\n${r.salida.slice(-800)}`;
}

/** Instala las dependencias de un árbol con su archivo de bloqueo. */
export async function instalar(arbol, env) {
  const orden = ajuste("COMPUERTA_INSTALACION", "pnpm install --frozen-lockfile");
  const r = await correr("sh", ["-c", orden], { cwd: arbol, env, limiteMs: 10 * 60 * 1000 });
  return r.codigo === 0
    ? null
    : `No se pudieron instalar las dependencias (${orden}):\n${r.salida.slice(-1500)}`;
}

export function existe(arbol, ruta) {
  return existsSync(join(arbol, ruta));
}

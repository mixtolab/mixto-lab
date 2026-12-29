// Los casos que la prueba de la imagen del modo servidor le corre a cada conector.
//
// Cada conector trae el suyo en su carpeta, fuera de `src/` (no es código del producto):
//
//   packages/connector-<id>/imagen/caso.mjs             obligatorio
//   packages/connector-<id>/imagen/caso-<otro>.mjs      uno por cada conector más del mismo paquete
//   packages/connector-<id>/imagen/fuente-simulada.mjs  solo si la fuente no corre en la prueba
//
// Si la fuente es un servidor que sí corre en un contenedor, el caso lo declara exportando
// `servicio` (`{ imagen, entorno?, listo }`) y la prueba lo levanta en su red.
//
// Qué conectores hay lo dice `scripts/connectors-installed.cjs`, la misma regla que arma el
// registro de la app (ADR 0081): aquí no hay una lista de conectores. `deploy/server/` solo
// corre lo que este cargador le entrega. La guía (`docs/connectors/guide.md`) dice qué tiene que
// probar un caso.
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { findConnectors } = createRequire(import.meta.url)("./connectors-installed.cjs");

/** Dónde vive el caso de un conector, relativo a su carpeta. */
export const CASO = "imagen/caso.mjs";
/** Los casos de los demás conectores de un paquete que trae varios (ADR 0233). */
const OTRO_CASO = /^caso-[a-z0-9-]+\.mjs$/;
/** Dónde vive su fuente simulada (opcional), relativo a su carpeta. */
export const FUENTE = "imagen/fuente-simulada.mjs";

/** Por qué el `servicio` que declara un caso no sirve, o `undefined` si sirve o no declara. */
function serviceProblem(servicio) {
  if (servicio === undefined) return undefined;
  if (typeof servicio !== "object" || servicio === null) return "tiene que ser un objeto";
  const { imagen, entorno = {}, listo } = servicio;
  if (typeof imagen !== "string" || !/:[\w.-]+$/.test(imagen) || imagen.endsWith(":latest")) {
    return "`imagen` tiene que ser una imagen con una etiqueta fija";
  }
  const texts = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
  if (!texts(listo) || listo.length === 0) {
    return "`listo` tiene que ser el comando (una lista de textos) que sale bien cuando ya atiende";
  }
  if (typeof entorno !== "object" || entorno === null || !texts(Object.values(entorno))) {
    return "`entorno` tiene que ser un objeto de textos";
  }
  return undefined;
}

/**
 * Los casos de todos los conectores de `root`, en el orden de `findConnectors` (y dentro de un
 * paquete, `caso.mjs` primero). Cada uno:
 * `{ name, dir, connectorId, run, caso, fuente, servicio }` (`fuente` es la ruta absoluta o `null`;
 * `servicio`, lo que declara el caso o `null`).
 *
 * Lanza un error que lista **todos** los problemas, con el nombre del conector en cada uno: un
 * conector sin caso, un caso que no exporta `connectorId` y `run`, o dos conectores con el mismo
 * `connectorId`. Un conector instalado sin caso nunca se salta en silencio.
 */
export async function loadCases(root) {
  const connectors = findConnectors(root);
  const cases = [];
  const problems = [];
  for (const connector of connectors) {
    const where = connector.dir;
    if (!existsSync(join(root, where, CASO))) {
      problems.push(
        `${connector.name}: no trae su caso de la imagen; falta ${where}/${CASO} (la guía dice qué tiene que probar)`,
      );
      continue;
    }
    const others = readdirSync(join(root, where, "imagen"))
      .filter((name) => OTRO_CASO.test(name))
      .sort()
      .map((name) => `imagen/${name}`);
    const fuente = join(root, where, FUENTE);
    for (const file of [CASO, ...others]) {
      const caso = join(root, where, file);
      let module;
      try {
        module = await import(pathToFileURL(caso).href);
      } catch (error) {
        problems.push(
          `${connector.name}: ${where}/${file} no se puede cargar (${error instanceof Error ? error.message : String(error)})`,
        );
        continue;
      }
      if (typeof module.connectorId !== "string" || module.connectorId === "") {
        problems.push(
          `${connector.name}: ${where}/${file} tiene que exportar \`connectorId\`, el id del manifiesto del conector`,
        );
        continue;
      }
      if (typeof module.run !== "function") {
        problems.push(`${connector.name}: ${where}/${file} tiene que exportar la función \`run\``);
        continue;
      }
      const invalid = serviceProblem(module.servicio);
      if (invalid) {
        problems.push(`${connector.name}: ${where}/${file}, en \`servicio\`: ${invalid}`);
        continue;
      }
      cases.push({
        name: connector.name,
        dir: connector.dir,
        connectorId: module.connectorId,
        run: module.run,
        caso,
        fuente: existsSync(fuente) ? fuente : null,
        servicio: module.servicio ?? null,
      });
    }
  }
  const owners = new Map();
  for (const item of cases) {
    const other = owners.get(item.connectorId);
    if (other) {
      problems.push(
        `${item.name} y ${other} declaran el mismo connectorId "${item.connectorId}" en su caso`,
      );
    } else {
      owners.set(item.connectorId, item.name);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `Casos de la imagen mal armados:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  return cases;
}

/**
 * Compara los conectores que la imagen anuncia con los casos. Devuelve los problemas (vacío si
 * calzan): un conector de la imagen sin caso, o un caso de un conector que la imagen no trae.
 */
export function compareWithImage(cases, installedIds) {
  const withCase = new Set(cases.map((item) => item.connectorId));
  const installed = new Set(installedIds);
  const problems = [];
  for (const id of [...installed].sort()) {
    if (!withCase.has(id)) problems.push(`la imagen trae el conector "${id}" y no tiene caso`);
  }
  for (const item of cases) {
    if (!installed.has(item.connectorId)) {
      problems.push(
        `${item.name} tiene caso para "${item.connectorId}" y la imagen no anuncia ese conector`,
      );
    }
  }
  return problems;
}

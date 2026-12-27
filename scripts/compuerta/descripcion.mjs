// La lectura de la descripción del PR, que es de donde salen sus declaraciones (ADR 0119 y 0139).
// No poder leerla no es un rojo del PR: se reintenta con espera creciente y, si sigue, se
// dice que no se pudo leer. Nunca se sigue sin ella: sería juzgar el PR sin haberla mirado.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { ajuste } from "./ejecutar.mjs";

/** Cuántas veces se le pide a GitHub antes de darse por vencido. */
export const INTENTOS = 5;
/** Lo que se espera tras el primer intento fallido; se dobla en cada uno: 5, 10, 20 y 40 s. */
const ESPERA_BASE_MS = Number(ajuste("COMPUERTA_ESPERA_GH_MS", "5000"));
/** Con tope: sin red, `gh` no puede dejar a la compuerta (y al turno del control) esperando. */
const PLAZO_DE_GH_MS = 60_000;

export class DescripcionIlegible extends Error {}

function pedir(pr, { env, signal }) {
  return new Promise((resolver, rechazar) => {
    execFile(
      "gh",
      ["pr", "view", pr, "--json", "body", "--jq", ".body"],
      { env, signal, timeout: PLAZO_DE_GH_MS, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolver(stdout);
        const motivo = error.killed
          ? `no respondió en ${PLAZO_DE_GH_MS / 1000} s`
          : stderr.trim().split("\n").at(-1) || error.message;
        rechazar(new Error(motivo));
      },
    );
  });
}

async function pedirConReintentos(pr, opciones, avisar) {
  // Sin número, `gh pr view` mira el PR de la rama en que esté parado: leería otro.
  if (!/^\d+$/.test(pr)) throw new DescripcionIlegible(`«${pr}» no es el número de un PR`);
  let espera = ESPERA_BASE_MS;
  for (let intento = 1; ; intento += 1) {
    try {
      return await pedir(pr, opciones);
    } catch (error) {
      if (intento === INTENTOS) {
        throw new DescripcionIlegible(
          `gh no pudo leer el PR #${pr} tras ${INTENTOS} intentos: ${error.message}`,
        );
      }
      avisar(
        `gh no pudo leer el PR #${pr} (intento ${intento} de ${INTENTOS}: ${error.message}); ` +
          `se reintenta en ${espera / 1000} s`,
      );
      await new Promise((resolver) => setTimeout(resolver, espera));
      espera *= 2;
    }
  }
}

function leerArchivo(ruta) {
  try {
    return readFileSync(ruta, "utf8");
  } catch (error) {
    throw new DescripcionIlegible(`no se pudo leer ${ruta}: ${error.message}`);
  }
}

/**
 * Junta los textos donde el PR declara: `--cuerpo`, `--declaracion` y la descripción de `--pr`.
 * Si alguno de los que se pidieron no se puede leer, lanza `DescripcionIlegible`.
 */
export async function leerDescripcion(
  { cuerpo, declaracion, pr },
  { env = process.env, signal, avisar = console.log } = {},
) {
  const textos = [];
  if (cuerpo !== undefined) textos.push(leerArchivo(cuerpo));
  if (declaracion !== undefined) textos.push(leerArchivo(declaracion));
  if (pr !== undefined) textos.push(await pedirConReintentos(pr, { env, signal }, avisar));
  return textos.join("\n");
}

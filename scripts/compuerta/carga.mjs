// La máquina cargada (K2, ADR 0139): un proceso de CPU por núcleo mientras corren los archivos de
// prueba nuevos o cambiados.
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ajuste } from "./ejecutar.mjs";

const QUEMADOR = join(dirname(fileURLToPath(import.meta.url)), "quemador.mjs");
/** Cuánto se espera a que todos los procesos de carga estén en marcha. */
const PLAZO_DE_ARRANQUE_MS = 30_000;

/**
 * Arranca los procesos de carga y espera a que todos avisen que están en marcha. Si alguno no
 * llega a estarlo, mata los demás y lanza un error: sin carga no se puede decir que se corrió con
 * carga. Devuelve `{ cuantos, entera(), detener() }`; `entera()` dice si todos siguen vivos.
 */
export async function arrancarCarga({ env, plazoMs = PLAZO_DE_ARRANQUE_MS } = {}) {
  const cuantos = Number(ajuste("COMPUERTA_QUEMADORES", String(availableParallelism())));
  if (!Number.isInteger(cuantos) || cuantos < 1) {
    throw new Error(`COMPUERTA_QUEMADORES no es un número de procesos: ${cuantos}`);
  }
  const guion = ajuste("COMPUERTA_QUEMADOR", QUEMADOR);
  const hijos = [];
  const detener = () => {
    for (const hijo of hijos) {
      if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill("SIGKILL");
    }
  };
  const listos = Array.from({ length: cuantos }, () => {
    const hijo = spawn(process.execPath, [guion], { env, stdio: ["pipe", "pipe", "ignore"] });
    hijos.push(hijo);
    hijo.stdin.on("error", () => {});
    return new Promise((resolver, rechazar) => {
      hijo.stdout.once("data", resolver);
      hijo.once("error", rechazar);
      hijo.once("exit", (codigo) => rechazar(new Error(`un proceso de carga salió (${codigo})`)));
    });
  });
  let reloj;
  const plazo = new Promise((_, rechazar) => {
    reloj = setTimeout(
      () => rechazar(new Error(`la carga no arrancó en ${plazoMs / 1000} s`)),
      plazoMs,
    );
  });
  try {
    await Promise.race([Promise.all(listos), plazo]);
  } catch (error) {
    detener();
    throw error;
  } finally {
    clearTimeout(reloj);
  }
  return {
    cuantos,
    pids: hijos.map((h) => h.pid),
    entera: () => hijos.every((h) => h.exitCode === null && h.signalCode === null),
    detener,
  };
}

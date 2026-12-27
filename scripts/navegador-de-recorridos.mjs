// El navegador de los recorridos, dentro de la imagen oficial de Playwright (ADR 0260).
//
// Las capturas de referencia de Linux dependen de las letras y bibliotecas de la máquina que
// dibuja. Con el navegador en una imagen fijada por su huella, CI y quien regenere una captura
// dibujan igual, sin depender de lo que traiga cada máquina ese día. La app, la base y los
// recorridos siguen corriendo en el equipo: el navegador llega a ellos por la propia conexión
// (`exposeNetwork` en `playwright.config.ts`).
//
// Uso: node scripts/navegador-de-recorridos.mjs
// Deja el contenedor andando y escribe `FLOWS_BROWSER_WS=ws://...` (en GitHub Actions lo suma al
// entorno de los pasos que siguen). Se apaga con el `docker rm -f` que también escribe. El puerto
// y el nombre los elige Docker: dos corridas en el mismo equipo no chocan.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as esperar } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

/**
 * La imagen, con la versión de `@playwright/test` del repo (lo comprueba su prueba) y la huella
 * del índice de sus arquitecturas. Al subir Playwright se cambian las dos y se miran las capturas.
 */
export const IMAGEN =
  "mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27";
/** Siempre la misma arquitectura que CI: en un equipo ARM las letras podrían dibujarse distinto. */
const ARQUITECTURA = "linux/amd64";
const PUERTO = 3000;
/** Solo acota cuánto se espera antes de dar el fallo; no decide nada más. */
const PLAZO_MS = 120_000;

const RAIZ = fileURLToPath(new URL("..", import.meta.url));

/** La carpeta de `playwright-core` que instaló el lockfile: el servidor es el mismo que el cliente. */
export function carpetaDelServidor(raiz = RAIZ) {
  let desde = join(raiz, "apps", "web", "package.json");
  for (const paquete of ["@playwright/test", "playwright", "playwright-core"]) {
    desde = createRequire(realpathSync(desde)).resolve(`${paquete}/package.json`);
  }
  return dirname(realpathSync(desde));
}

const docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * Lo que el contenedor escribió, por sus dos salidas: `docker logs` devuelve cada una por la suya y
 * el motivo de una caída suele estar en la de error.
 */
function registroDe(id) {
  const r = spawnSync("docker", ["logs", id], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`No se pudo leer el registro de ${id}: ${r.stderr}`);
  return `${r.stdout}${r.stderr}`.trim();
}

/** Levanta el navegador y devuelve el identificador del contenedor y su dirección. */
export async function levantar() {
  const id = execFileSync(
    "docker",
    [
      "run",
      "--detach",
      "--init",
      `--platform=${ARQUITECTURA}`,
      "--user=pwuser",
      "--workdir=/home/pwuser",
      // Solo este equipo alcanza el puerto.
      `--publish=127.0.0.1::${PUERTO}`,
      `--volume=${carpetaDelServidor()}:/playwright-core:ro`,
      IMAGEN,
      "node",
      "/playwright-core/cli.js",
      "run-server",
      `--port=${PUERTO}`,
      "--host=0.0.0.0",
    ],
    // El avance de la descarga de la imagen se ve; la salida es solo el identificador.
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ).trim();
  const limite = Date.now() + PLAZO_MS;
  while (!registroDe(id).includes("Listening on")) {
    const vivo = docker(["inspect", "--format={{.State.Running}}", id]) === "true";
    if (!vivo || Date.now() > limite) {
      const registro = registroDe(id);
      docker(["rm", "--force", id]);
      throw new Error(`El navegador de los recorridos no quedó escuchando:\n${registro}`);
    }
    await esperar(500);
  }
  const direccion = docker(["port", id, `${PUERTO}/tcp`]).split("\n")[0];
  return { id, ws: `ws://${direccion}/` };
}

if (llamadoDirecto(import.meta.url)) {
  const { id, ws } = await levantar();
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `FLOWS_BROWSER_WS=${ws}\n`);
  console.log(`FLOWS_BROWSER_WS=${ws}`);
  console.log(`Para apagarlo: docker rm -f ${id.slice(0, 12)}`);
}

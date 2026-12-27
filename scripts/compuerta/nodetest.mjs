// Las pruebas de node:test (guiones y despliegue). node no tiene "exigir aserciones", pero sí dice
// qué prueba se saltó o quedó pendiente, y eso no se permite (ADR 0119).
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ajuste, correr, enParalelo, PARALELO } from "./ejecutar.mjs";

/** El reportero con líneas: vive junto a este archivo, en la copia de main. */
const CON_LINEAS = join(dirname(fileURLToPath(import.meta.url)), "reportero-node.mjs");
/** Dónde lo ve la prueba que corre en un contenedor. */
const CON_LINEAS_EN_CONTENEDOR = "/compuerta/reportero-node.mjs";

/** Lee lo que dejó el reportero con líneas. Lo que no sea una de sus líneas se salta. */
export function leerLineas(texto) {
  const pruebas = [];
  for (const linea of texto.split("\n")) {
    if (!linea.startsWith('{"nombre":')) continue;
    // Una línea suya que no se puede leer es una prueba que se perdería: es un error.
    pruebas.push(JSON.parse(linea));
  }
  return pruebas;
}

/** Pruebas que solo corren en Linux: en otro sistema van en un contenedor Linux. */
export const SOLO_LINUX = ["deploy/backup.test.mjs"];

/** El TAP escribe `\#` y `\\` por `#` y `\` en los nombres: sin esto no calzan con los del otro lector. */
const sinEscapes = (nombre) => nombre.replace(/\\([#\\])/g, "$1");

/** Lee la salida TAP de `node --test` y devuelve cada prueba con su estado. */
export function leerTap(texto) {
  const pila = [];
  const pruebas = [];
  for (const linea of texto.split("\n")) {
    const sangria = /^( *)/.exec(linea)[1].length;
    const nivel = Math.floor(sangria / 4);
    const subprueba = /^ *# Subtest: (.*)$/.exec(linea);
    if (subprueba) {
      pila.length = nivel;
      pila[nivel] = sinEscapes(subprueba[1]);
      continue;
    }
    const resultado = /^ *(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO|skip|todo).*)?$/.exec(linea);
    if (!resultado) continue;
    const [, veredicto, nombre, directiva] = resultado;
    const ancestros = pila.slice(0, nivel);
    const completo = [...ancestros, sinEscapes(nombre)].join(" > ");
    let estado = veredicto === "ok" ? "passed" : "failed";
    if (directiva !== undefined) estado = directiva.toLowerCase() === "skip" ? "skipped" : "todo";
    pruebas.push({ nombre: completo, estado });
  }
  return pruebas;
}

/**
 * Corre las pruebas de node:test indicadas en un árbol, un archivo por proceso (así cada prueba
 * sabe de qué archivo es). En un sistema que no es Linux, las que son solo de Linux corren en un
 * contenedor.
 *
 * Con `carpetaSalida`, la salida cruda de cada archivo queda ahí (`<archivo>.salida.txt`, con «/»
 * cambiado por «_»), para que la compuerta la guarde si cae (ADR 0206). Lo de cada archivo va en
 * `archivos`: `{ archivo, salida, problema, pruebas }`, con `salida` en `null` sin carpeta.
 */
export async function correrNode({
  arbol,
  archivos,
  env: entorno,
  plataforma = process.platform,
  conLineas = false,
  carpetaSalida = null,
}) {
  if (carpetaSalida !== null) mkdirSync(carpetaSalida, { recursive: true });
  // Si la compuerta misma corre dentro de `node --test` (sus pruebas), node cree que cada prueba
  // que lanza es recursiva y no la corre.
  const { NODE_TEST_CONTEXT: _contexto, ...env } = entorno;
  const trabajos = archivos.map((archivo) => async () => {
    const enContenedor = plataforma !== "linux" && SOLO_LINUX.includes(archivo);
    // El contenedor lleva un nombre propio de esta corrida. Matar al cliente de docker no detiene el
    // contenedor: si la prueba se cuelga o cortan la compuerta, se borra por su nombre.
    const contenedor = `compuerta-${randomUUID()}`;
    const salidaEn =
      carpetaSalida === null
        ? null
        : join(carpetaSalida, `${archivo.replaceAll("/", "_")}.salida.txt`);
    const r = enContenedor
      ? await correr(
          "docker",
          [
            "run",
            "--rm",
            "--name",
            contenedor,
            "-v",
            `${arbol}:/repo:ro`,
            ...(conLineas ? ["-v", `${CON_LINEAS}:${CON_LINEAS_EN_CONTENEDOR}:ro`] : []),
            "-w",
            "/repo",
            ajuste("COMPUERTA_IMAGEN_NODE", "node:24-bookworm-slim"),
            "node",
            "--test",
            `--test-reporter=${conLineas ? CON_LINEAS_EN_CONTENEDOR : "tap"}`,
            archivo,
          ],
          {
            cwd: arbol,
            env,
            alMatar: () => spawnSync("docker", ["rm", "-f", "-v", contenedor], { stdio: "ignore" }),
            salidaEn,
          },
        )
      : await correr(
          "node",
          ["--test", `--test-reporter=${conLineas ? CON_LINEAS : "tap"}`, archivo],
          { cwd: arbol, env, salidaEn },
        );
    let crudas = [];
    let ilegible = null;
    try {
      crudas = conLineas ? leerLineas(r.salida) : leerTap(r.salida);
    } catch (error) {
      ilegible = `${archivo}: no se pudo leer lo que dejó su corrida: ${error.message}`;
    }
    const leidas = crudas.map((p) => ({
      ...p,
      archivo,
      id: `${archivo} :: ${p.nombre}`,
    }));
    let problema = null;
    // Se corrió y se leyó, pero no terminó bien: no es lo mismo que no poder leer nada.
    let incompleta = false;
    if (ilegible !== null) problema = ilegible;
    else if (r.vencido) {
      problema = `${archivo}: no terminó: posible cuelgue`;
      incompleta = true;
    } else if (leidas.length === 0)
      problema = `${archivo}: no dejó resultados (salió con ${r.codigo}):\n${r.salida.slice(-1200)}`;
    else if (r.codigo !== 0 && !leidas.some((p) => p.estado === "failed")) {
      // La salida se guarda solo hasta un tope: la falla pudo quedar fuera de lo que se leyó.
      problema = `${archivo}: salió con ${r.codigo} sin ninguna prueba fallida en lo que se pudo leer:\n${r.salida.slice(-1200)}`;
      incompleta = true;
    }
    return {
      leidas,
      problema,
      incompleta: incompleta ? archivo : null,
      archivo: { archivo, salida: salidaEn, problema, pruebas: leidas },
    };
  });
  const resultados = await enParalelo(trabajos, PARALELO);
  return {
    pruebas: resultados.flatMap((r) => r.leidas),
    problemas: resultados.map((r) => r.problema).filter((p) => p !== null),
    incompletas: resultados
      .filter((r) => r.incompleta !== null)
      .map((r) => ({ archivo: r.incompleta, problema: r.problema })),
    archivos: resultados.map((r) => r.archivo),
  };
}

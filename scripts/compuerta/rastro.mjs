// El rastro de un paquete que no terminó (ADR 0129): lo que se guarda cuando un paquete
// pasa su tope, antes de matarlo, en un archivo que sobrevive a la corrida.
//
// Tres cosas, cada una con su propio plazo y todas a la vez: el final de la salida del paquete, los
// procesos de su grupo y lo que esperan las sesiones de la base. Lo que no responde se anota y se
// sigue: recoger el rastro nunca puede dejar a la compuerta esperando, ni cambiar el veredicto.

import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  enUnaLinea,
  limpiarConsulta,
  limpiarLinea,
  limpiarTexto,
  PREFIJO_DE_LA_BASE,
  tacharValores,
  valoresSecretos,
} from "./limpieza.mjs";

const HIJO_DE_LA_BASE = join(dirname(fileURLToPath(import.meta.url)), "rastro-base.mjs");

/** Cuántos rastros se conservan en la carpeta: al escribir uno nuevo se borran los más viejos. */
export const RASTROS_QUE_SE_CONSERVAN = 20;
/** Cuánto de la salida del paquete se guarda (el final). */
const TOPE_DE_SALIDA = 100_000;
/** Cuántos procesos se listan. */
const TOPE_DE_PROCESOS = 200;
/** Cuántas filas de cada lista de la base se escriben, diga lo que diga quien las manda. */
const TOPE_DE_FILAS_DE_LA_BASE = 100;

/**
 * Los rastros que escribió este proceso. Una corrida no poda los suyos: su resumen los nombra, y con
 * más de 20 en una corrida (16 paquetes, hasta cuatro pasos cada uno) borraba los primeros antes de
 * mostrarlos. Los poda la corrida siguiente.
 */
const deEstaCorrida = new Set();

/** El nombre de un rastro: fecha, paquete y 8 hex al azar (nunca un número de proceso). */
const NOMBRE = /^\d{8}T\d{6}Z-[A-Za-z0-9_.-]+-[0-9a-f]{8}\.txt$/;

/**
 * La carpeta de los rastros: la de caché del usuario (`$XDG_CACHE_HOME/mixto/compuerta-rastros`, o
 * `~/.cache/mixto/compuerta-rastros`), o la que diga `COMPUERTA_RASTROS`.
 */
export function carpetaDeRastros(env = process.env) {
  if ((env.COMPUERTA_RASTROS ?? "") !== "") return env.COMPUERTA_RASTROS;
  const cache = (env.XDG_CACHE_HOME ?? "") !== "" ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
  return join(cache, "mixto", "compuerta-rastros");
}

/** Cuánto puede tardar toda la recolección. */
export function plazoDeRecoleccion(env = process.env) {
  const valor = Number(env.COMPUERTA_RECOLECCION_MS);
  return Number.isFinite(valor) && valor > 0 ? valor : 20_000;
}

function fechaParaNombre(ahora) {
  return ahora.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
}

/** Pasa la lista de `ps` a procesos: el grupo del paquete y lo que cuelga de él. */
export function procesosDelGrupo(textoPs, grupo) {
  const todos = [];
  for (const linea of textoPs.split("\n")) {
    const trozos = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(linea);
    if (trozos === null) continue;
    todos.push({
      pid: Number(trozos[1]),
      ppid: Number(trozos[2]),
      grupo: Number(trozos[3]),
      tiempo: trozos[4],
      estado: trozos[5],
      comando: trozos[6],
    });
  }
  const elegidos = new Map(todos.filter((p) => p.grupo === grupo).map((p) => [p.pid, p]));
  // Lo que se fue a otro grupo pero sigue colgando de un proceso del paquete: también es suyo.
  let creció = true;
  while (creció) {
    creció = false;
    for (const proceso of todos) {
      if (!elegidos.has(proceso.pid) && elegidos.has(proceso.ppid)) {
        elegidos.set(proceso.pid, { ...proceso, otroGrupo: true });
        creció = true;
      }
    }
  }
  return [...elegidos.values()].sort((a, b) => a.pid - b.pid);
}

/**
 * De lo que fue anotando el reportero de la compuerta (`reportero.mjs`), los archivos y las pruebas
 * que empezaron y no terminaron: lo que vitest tenía en marcha cuando el paquete se colgó.
 */
export function enCursoSegunElReporte(textoDelReporte) {
  const archivos = new Map();
  const pruebas = new Map();
  for (const linea of textoDelReporte.split("\n")) {
    if (linea.trim() === "") continue;
    let dato;
    try {
      dato = JSON.parse(linea);
    } catch {
      continue; // una línea que se cortó a medias
    }
    if (dato === null || typeof dato !== "object") continue;
    // El archivo lo escribe el proceso de vitest, donde corre código del PR: lo que no sea texto se
    // toma como texto, y nunca hace caer la recolección.
    const archivo = String(dato.archivo ?? "");
    const nombre = String(dato.nombre ?? "");
    if (dato.tipo === "archivo-inicio") archivos.set(archivo, archivo);
    else if (dato.tipo === "archivo-fin") archivos.delete(archivo);
    else if (dato.tipo === "prueba-inicio")
      pruebas.set(`${archivo} :: ${nombre}`, { archivo, nombre });
    else if (dato.tipo === "prueba-fin") pruebas.delete(`${archivo} :: ${nombre}`);
  }
  return { archivos: [...archivos.values()], pruebas: [...pruebas.values()] };
}

/** Un número entero de lo que mandó el hijo de la base, o `-`. */
function entero(valor) {
  if (typeof valor === "number" && Number.isSafeInteger(valor)) return String(valor);
  return typeof valor === "string" && /^-?\d{1,18}$/.test(valor) ? valor : "-";
}

/** Una palabra de las que usa Postgres (un estado, un tipo de candado, un evento de espera), o `-`. */
function palabra(valor) {
  return typeof valor === "string" && /^[A-Za-z0-9_ ().:-]{1,64}$/.test(valor) ? valor : "-";
}

/** Un nombre que alguien eligió (una base, una aplicación): en una línea, limpio y corto. */
function nombre(valor, secretos) {
  if (typeof valor !== "string" || valor === "") return "-";
  return limpiarLinea(enUnaLinea(valor), secretos).slice(0, 100);
}

function filas(valor) {
  if (!Array.isArray(valor)) return [];
  return valor
    .filter((fila) => fila !== null && typeof fila === "object")
    .slice(0, TOPE_DE_FILAS_DE_LA_BASE);
}

/**
 * Da forma de texto a lo que respondió el hijo de la base. El hijo carga `pg` del árbol del PR, así
 * que su respuesta es un dato de afuera: aquí cada campo se comprueba y se vuelve a limpiar (un
 * número es un número, una palabra de Postgres es una palabra, la consulta pierde otra vez sus
 * valores, y nada trae un salto de línea ni un valor secreto conocido). Lo que no calza sale como `-`.
 */
export function textoDeLaBase(dato, secretos = []) {
  if (dato === null || typeof dato !== "object") {
    return ["No se pudo recoger lo que espera la base."];
  }
  if (dato.estado !== "ok") {
    const motivo =
      typeof dato.motivo === "string" ? limpiarLinea(enUnaLinea(dato.motivo), secretos) : "-";
    return [`No se pudo recoger lo que espera la base: ${motivo}`];
  }
  const lineas = [
    "Sesiones de todo el servidor (corren varios paquetes a la vez: no se sabe cuáles son de este).",
    "Solo las que no están ociosas o están bloqueadas.",
    "",
  ];
  const sesiones = filas(dato.sesiones);
  if (sesiones.length === 0) lineas.push("  (ninguna sesión esperando ni trabajando)");
  for (const s of sesiones) {
    const bloqueadaPor = Array.isArray(s.bloqueadaPor)
      ? s.bloqueadaPor.slice(0, TOPE_DE_FILAS_DE_LA_BASE).map(entero)
      : [];
    // Los valores conocidos se tachan antes: `limpiarConsulta` cambia los números y, después de
    // eso, una URL que venga dentro ya no se reconoce entera.
    const consulta =
      typeof s.consulta === "string"
        ? limpiarConsulta(tacharValores(enUnaLinea(s.consulta), secretos))
        : "-";
    lineas.push(
      `  pid ${entero(s.pid)} base=${nombre(s.base, secretos)} app=${nombre(s.aplicacion, secretos)} estado=${palabra(s.estado)} ` +
        `espera=${palabra(s.esperaTipo)}/${palabra(s.espera)} en_estado=${entero(s.segundosEnEstado)}s ` +
        `en_transaccion=${entero(s.segundosEnTransaccion)}s bloqueada_por=[${bloqueadaPor.join(",")}]`,
      `      consulta: ${consulta}`,
    );
  }
  lineas.push("", "Candados sin conceder (pg_locks):");
  const sinConceder = filas(dato.sinConceder);
  if (sinConceder.length === 0) lineas.push("  (ninguno)");
  for (const c of sinConceder) {
    lineas.push(
      `  pid ${entero(c.pid)} ${palabra(c.tipo)} ${palabra(c.modo)} base=${entero(c.base)} clase=${entero(c.clase)} ` +
        `objeto=${entero(c.objeto)} subobjeto=${entero(c.subobjeto)} esperando_hace=${entero(c.segundosEnEstado)}s`,
    );
  }
  lineas.push("", "Candados consultivos concedidos, por sesión (las reservas de las pruebas):");
  const reservas = filas(dato.reservas);
  if (reservas.length === 0) lineas.push("  (ninguno)");
  for (const r of reservas) {
    lineas.push(
      `  pid ${entero(r.pid)} base=${nombre(r.base, secretos)} app=${nombre(r.aplicacion, secretos)} estado=${palabra(r.estado)} candados=${entero(r.candados)}`,
    );
  }
  return lineas;
}

/**
 * El final de la salida de un paquete, hasta `tope` caracteres. Si hay que cortar, el corte cae en
 * cualquier parte de una línea, y una línea a medias no se puede limpiar con seguridad (de
 * `postgres://usuario:clave@servidor` puede quedar `uario:clave@servidor`, que ya no tiene forma de
 * URL): la primera línea, la del corte, no se escribe. Sin ningún salto de línea no queda nada.
 *
 * `correr` lee como mucho los últimos 2 000 000 bytes de la salida; eso son siempre más caracteres
 * que este tope, así que su corte también pasa por aquí.
 */
export function finalDeLaSalida(salida, tope = TOPE_DE_SALIDA) {
  const texto = String(salida ?? "");
  if (texto.length <= tope) return texto;
  const final = texto.slice(-tope);
  const salto = final.indexOf("\n");
  return salto === -1 ? "" : final.slice(salto + 1);
}

/** Lee la línea de JSON que dejó el hijo de la base, o null. */
export function leerRespuestaDeLaBase(salida) {
  const linea = salida
    .split("\n")
    .reverse()
    .find((l) => l.startsWith(PREFIJO_DE_LA_BASE));
  if (linea === undefined) return null;
  try {
    return JSON.parse(linea.slice(PREFIJO_DE_LA_BASE.length));
  } catch {
    return null;
  }
}

/**
 * Borra los rastros más viejos y deja los `conservar` más recientes. Solo toca archivos con el
 * nombre de un rastro, nunca otra cosa; los `protegidos` (los de la corrida en marcha) no se borran
 * aunque sean más de `conservar` o la hora del disco los ponga viejos.
 * Devuelve las notas de lo que no se pudo borrar: el veredicto no depende de eso.
 */
export function podarRastros(
  carpeta,
  { conservar = RASTROS_QUE_SE_CONSERVAN, protegidos = [], borrar = unlinkSync } = {},
) {
  const notas = [];
  let nombres;
  try {
    nombres = readdirSync(carpeta).filter((nombre) => NOMBRE.test(nombre));
  } catch (error) {
    return [`no se pudo leer la carpeta de rastros para podarla: ${error.message}`];
  }
  const rastros = [];
  for (const nombre of nombres) {
    const ruta = join(carpeta, nombre);
    try {
      const datos = lstatSync(ruta);
      if (datos.isFile()) rastros.push({ nombre, ruta, hora: datos.mtimeMs });
    } catch {
      // desapareció mientras tanto
    }
  }
  rastros.sort((a, b) => b.hora - a.hora || (a.nombre < b.nombre ? 1 : -1));
  const aConservar = new Set(rastros.slice(0, conservar).map((r) => r.ruta));
  for (const ruta of protegidos) aConservar.add(ruta);
  for (const rastro of rastros) {
    if (aConservar.has(rastro.ruta)) continue;
    try {
      borrar(rastro.ruta);
    } catch (error) {
      if (error?.code !== "ENOENT")
        notas.push(`no se pudo borrar el rastro viejo ${rastro.nombre}: ${error.message}`);
    }
  }
  return notas;
}

/** Escribe el archivo con permisos 0600 en una carpeta 0700, sin pisar nada. Devuelve su ruta. */
function escribirArchivo(carpeta, nombreBase, texto, ahora) {
  mkdirSync(carpeta, { recursive: true, mode: 0o700 });
  // Una carpeta que ya existía con otros permisos se cierra: lo que guarda no es para todos.
  try {
    chmodSync(carpeta, 0o700);
  } catch {
    // de otro usuario: se escribe igual, con el archivo en 0600
  }
  for (let intento = 0; intento < 5; intento += 1) {
    const ruta = join(
      carpeta,
      `${fechaParaNombre(ahora)}-${nombreBase}-${randomBytes(4).toString("hex")}.txt`,
    );
    let fd;
    try {
      fd = openSync(ruta, "wx", 0o600);
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
    try {
      writeSync(fd, texto);
    } finally {
      closeSync(fd);
    }
    return ruta;
  }
  throw new Error("no se pudo elegir un nombre que no existiera");
}

/**
 * Recoge el rastro de un comando que pasó su tope, o que terminó solo sin dejar lo que tenía que
 * dejar (`fin` dice cómo), y lo guarda en un archivo. No lanza nunca.
 * Devuelve `{ ruta, avisos }`, o `{ ruta: null, motivo, avisos }` si ni el archivo se pudo escribir.
 *
 * `correr` es el de `ejecutar.mjs` (se le pasa para no importarlo en círculo). Las dos partes que
 * pueden colgarse (la lista de procesos y la base) corren como procesos aparte, con su plazo y a la
 * vez: si no responden, `correr` las mata y el rastro lo dice.
 */
export async function recogerRastro({
  correr,
  arbol,
  paquete,
  fase,
  comando,
  limiteMs,
  pid,
  salida,
  env,
  reporte = null,
  fin = null,
  ahora = new Date(),
}) {
  const avisos = [];
  try {
    const plazoMs = plazoDeRecoleccion(env);
    const secretos = valoresSecretos(env);
    // `COMPUERTA_PS_MS` es para las pruebas de la compuerta (ADR 0170): le dan a `ps`, que siempre
    // responde, un plazo aparte del de la base, que en ellas no responde nunca.
    const plazoDePsMs = Number(env.COMPUERTA_PS_MS) || Math.min(5000, plazoMs);
    const [ps, base] = await Promise.all([
      correr("ps", ["-axo", "pid=,ppid=,pgid=,etime=,state=,command="], {
        cwd: arbol,
        env: { PATH: env.PATH ?? "" },
        limiteMs: plazoDePsMs,
      }),
      (env.TEST_DATABASE_URL ?? "").trim() === ""
        ? Promise.resolve(null)
        : correr(process.execPath, [HIJO_DE_LA_BASE, arbol], {
            cwd: arbol,
            // Solo lo que necesita: el hijo carga código del árbol del PR y no ve el resto del entorno.
            env: { PATH: env.PATH ?? "", TEST_DATABASE_URL: env.TEST_DATABASE_URL },
            limiteMs: plazoMs,
          }),
    ]);

    const lineas = [
      fin === null
        ? `Rastro de un paquete que no terminó (compuerta, issue #443, ADR 0129)`
        : `Rastro de un paquete que terminó sin dejar informe (compuerta, ADR 0170)`,
      `Paquete: ${paquete}`,
      `Fase: ${fase}`,
      fin === null
        ? `Pasó el tope de ${Math.round(limiteMs / 1000)} s; recogido el ${ahora.toISOString()}`
        : `Terminó solo: ${limpiarLinea(fin, secretos)}; recogido el ${ahora.toISOString()}`,
      `Comando: ${limpiarLinea(comando, secretos)}`,
      "No se escribe aquí ninguna variable de entorno ni el valor de ninguna consulta.",
      "",
      `== Final de la salida del paquete (hasta ${TOPE_DE_SALIDA} caracteres)`,
      limpiarTexto(finalDeLaSalida(salida), secretos),
    ];
    if (reporte !== null) {
      lineas.push("", "== Lo que vitest tenía en marcha (según el reportero de la compuerta)");
      let enCurso = null;
      try {
        enCurso = enCursoSegunElReporte(readFileSync(reporte, "utf8"));
      } catch {
        lineas.push("No se pudo leer lo que anotó el reportero.");
      }
      if (enCurso !== null) {
        const sinArbol = (ruta) => {
          const relativa = relative(arbol, ruta);
          return relativa.startsWith("..") ? ruta : relativa;
        };
        // El nombre de una prueba puede traer saltos de línea: aquí cada una ocupa una sola.
        const limpio = (texto) => limpiarLinea(enUnaLinea(texto), secretos);
        lineas.push("Archivos que empezaron y no terminaron:");
        for (const archivo of enCurso.archivos.slice(0, TOPE_DE_PROCESOS)) {
          lineas.push(`  ${limpio(sinArbol(archivo))}`);
        }
        if (enCurso.archivos.length === 0) lineas.push("  (ninguno)");
        lineas.push("Pruebas que empezaron y no terminaron:");
        for (const prueba of enCurso.pruebas.slice(0, TOPE_DE_PROCESOS)) {
          lineas.push(`  ${limpio(sinArbol(prueba.archivo))} :: ${limpio(prueba.nombre)}`);
        }
        if (enCurso.pruebas.length === 0) lineas.push("  (ninguna)");
      }
    }
    lineas.push("", "== Procesos del grupo del paquete (y los que cuelgan de ellos)");
    if (ps.vencido || ps.codigo !== 0) {
      lineas.push(
        `No se pudo listar los procesos (${ps.vencido ? `no respondió en ${Math.round(plazoDePsMs / 1000)} s` : `salió con ${ps.codigo}`}).`,
      );
    } else {
      const procesos = procesosDelGrupo(ps.salida, pid);
      lineas.push("pid ppid grupo tiempo estado comando");
      for (const p of procesos.slice(0, TOPE_DE_PROCESOS)) {
        lineas.push(
          `${p.pid} ${p.ppid} ${p.grupo} ${p.tiempo} ${p.estado} ${limpiarLinea(p.comando, secretos)}${p.otroGrupo ? "   (en otro grupo, hijo de uno del paquete)" : ""}`,
        );
      }
      if (procesos.length === 0) lineas.push("(ninguno: el grupo ya no existía)");
      if (procesos.length > TOPE_DE_PROCESOS)
        lineas.push(`… y ${procesos.length - TOPE_DE_PROCESOS} más`);
    }
    lineas.push("", "== Lo que espera la base de datos");
    if (base === null) {
      lineas.push("No hay TEST_DATABASE_URL: no se miró la base.");
    } else if (base.vencido) {
      lineas.push(
        `La base no respondió en ${Math.round(plazoMs / 1000)} s: se anota y se sigue. No hay sesiones que mostrar.`,
      );
    } else {
      // Una respuesta con otra forma pierde esta sección, no el rastro entero.
      try {
        lineas.push(...textoDeLaBase(leerRespuestaDeLaBase(base.salida), secretos));
      } catch {
        lineas.push("No se pudo leer lo que respondió quien mira la base.");
      }
    }
    lineas.push("");

    const carpeta = carpetaDeRastros(env);
    const ruta = escribirArchivo(carpeta, paquete.replaceAll("/", "_"), lineas.join("\n"), ahora);
    deEstaCorrida.add(ruta);
    for (const nota of podarRastros(carpeta, { protegidos: deEstaCorrida })) avisos.push(nota);
    return { ruta, avisos };
  } catch (error) {
    return {
      ruta: null,
      motivo: `no se pudo guardar el rastro: ${error instanceof Error ? error.message : String(error)}`,
      avisos,
    };
  }
}

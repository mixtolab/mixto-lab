// Sin residuos (K3, ADR 0139): lo que una corrida deja vivo o escrito y que la siguiente va a
// encontrar. Se mira alrededor de la última corrida, la de los archivos de prueba del PR, para que
// lo que deje una prueba que el PR no toca no caiga sobre él.
//
// Cada clase dice qué es «de esta corrida»: los procesos, los que seguían en el grupo de un comando
// que la compuerta lanzó cuando ese comando terminó; los contenedores, los nuevos que montan una de
// sus carpetas; los archivos, los que git ve en el árbol, que empezó limpio; en Postgres, lo que no estaba antes
// (el servidor de la corrida es suyo). La compuerta no borra ni mata nada de lo que encuentra.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ajuste, correr, vigilarGrupos } from "./ejecutar.mjs";
import { limpiarLinea, valoresSecretos } from "./limpieza.mjs";

export const PREFIJO_DE_LA_FOTO = "RESIDUOS-BASE ";

const FOTO_DE_BASE = join(dirname(fileURLToPath(import.meta.url)), "residuos-base.mjs");
/** Cuánto se espera la foto de un Postgres, y cada comando de git o docker, antes de cortarlo. */
const PLAZO_DE_LECTURA_MS = 15_000;
/** Cuánto se le da a lo que se está cerrando antes de llamarlo residuo. Se corta apenas no queda nada. */
const GRACIA_MS = 10_000;
const PAUSA_MS = 500;
/** Cuántos residuos de una clase se nombran. */
const TOPE_DE_NOMBRES = 25;

/** Los Postgres que se miran: el de la corrida y el de Postgres 17. */
const POSTGRES = ["TEST_DATABASE_URL", "TEST_PG17_URL"];

function leer(orden, args, opciones = {}) {
  const r = spawnSync(orden, args, {
    encoding: "utf8",
    timeout: PLAZO_DE_LECTURA_MS,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    ...opciones,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`${orden} salió con ${r.status}: ${(r.stderr ?? "").trim().slice(0, 300)}`);
  }
  return r.stdout;
}

export function leerFotoDeBase(salida) {
  const linea = salida.split("\n").find((l) => l.startsWith(PREFIJO_DE_LA_FOTO));
  if (linea === undefined) throw new Error("no respondió a tiempo o no dejó su respuesta");
  const dato = JSON.parse(linea.slice(PREFIJO_DE_LA_FOTO.length));
  if (typeof dato?.error === "string") throw new Error(dato.error);
  const valida = ["bases", "roles", "sesiones"].every((clase) => Array.isArray(dato?.[clase]));
  if (!valida) throw new Error("su respuesta no trae bases, roles y sesiones");
  return dato;
}

async function fotoDeBase(arbol, env, variable) {
  const guion = ajuste("COMPUERTA_RESIDUOS_BASE", FOTO_DE_BASE);
  const r = await correr(process.execPath, [guion, arbol, variable], {
    cwd: arbol,
    env,
    limiteMs: Number(ajuste("COMPUERTA_RESIDUOS_PLAZO_MS", String(PLAZO_DE_LECTURA_MS))),
  });
  return leerFotoDeBase(r.salida);
}

/** Los archivos del árbol que git ve cambiados o sin seguir (lo ignorado no cuenta). */
function archivosSueltos(arbol) {
  const salida = leer("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
    cwd: arbol,
  });
  return salida.split("\0").filter((l) => l !== "");
}

/** Los contenedores que existen. `null` si no hay docker: desde aquí no se pudo crear ninguno. */
function contenedores(docker) {
  try {
    return leer(docker, ["ps", "-a", "-q", "--no-trunc"]).split("\n").filter(Boolean);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** De los contenedores nuevos, los que montan algo de las carpetas de la corrida. */
function contenedoresDe(docker, ids, raices) {
  if (ids.length === 0) return [];
  const formato =
    '{{.Name}}\t{{.Config.Image}}\t{{range .Mounts}}{{.Source}}|{{end}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}';
  const hallados = [];
  for (const id of ids) {
    let linea;
    try {
      linea = leer(docker, ["inspect", "--format", formato, id]).trim();
    } catch (error) {
      // Entre la lista y la consulta pudo borrarse: entonces no es un residuo. Si sigue, no se pudo mirar.
      if (!(contenedores(docker) ?? []).includes(id)) continue;
      throw error;
    }
    const [nombre = "", imagen = "", montajes = ""] = linea.split("\t");
    const suyo = montajes
      .split("|")
      .some((ruta) => raices.some((r) => ruta === r || ruta.startsWith(`${r}/`)));
    if (suyo) hallados.push(`${nombre.replace(/^\//, "")} (imagen ${imagen})`);
  }
  return hallados;
}

/** Las líneas de `ps -o pid=,pgid=,command=`. */
export function leerProcesos(salida) {
  const procesos = [];
  for (const linea of salida.split("\n")) {
    if (linea.trim() === "") continue;
    const partes = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(linea);
    if (partes === null)
      throw new Error(`no entiendo esta línea de ps: ${limpiarLinea(linea).slice(0, 80)}`);
    procesos.push({ pid: Number(partes[1]), grupo: Number(partes[2]), comando: partes[3] });
  }
  return procesos;
}

export function procesos() {
  const todos = leerProcesos(
    leer(ajuste("COMPUERTA_PS", "ps"), ["-axww", "-o", "pid=,pgid=,command="]),
  );
  // Una lista en la que no está quien la pidió no es la lista de los procesos.
  if (!todos.some((p) => p.pid === process.pid)) {
    throw new Error("la lista de procesos no trae ni a la propia compuerta");
  }
  return todos;
}

const espera = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

/**
 * Toma la foto de antes y empieza a vigilar los comandos que se lancen. Devuelve `terminar()`, que
 * se llama cuando la corrida acabó y devuelve `{ rojos, hallazgos, informe }`. Lo que no
 * se puede leer es rojo, no se declara y no corta lo demás. De lo que falló antes no se vuelve a
 * esperar después.
 */
export async function vigilarResiduos({ arbol, env, conBase, raices }) {
  const rojos = [];
  const noSePudo = (que, error) =>
    rojos.push(`Sin residuos: no se pudo mirar ${que}: ${error.message}`);
  const docker = ajuste("COMPUERTA_DOCKER", "docker");
  const antes = { postgres: new Map() };
  try {
    antes.contenedores = contenedores(docker);
  } catch (error) {
    noSePudo("los contenedores", error);
  }
  for (const variable of conBase ? POSTGRES : []) {
    try {
      antes.postgres.set(variable, await fotoDeBase(arbol, env, variable));
    } catch (error) {
      noSePudo(`el Postgres de ${variable}`, error);
    }
  }
  const vigia = vigilarGrupos();

  return {
    async terminar() {
      const grupos = vigia.detener();
      rojos.push(...grupos.errores.map((e) => `Sin residuos: no se pudo mirar los procesos: ${e}`));
      // Sin ningún comando entre las dos fotos no hubo corrida: lo que digan los procesos, los
      // contenedores y los Postgres no habla de las pruebas. Solo los archivos miran el árbol entero.
      const huboCorrida = grupos.terminados > 0;
      const secretos = valoresSecretos(env);
      const dondeMontan = raices.flatMap((r) => {
        try {
          return [r, realpathSync(r)];
        } catch {
          return [r];
        }
      });
      const fallaron = new Set();
      const mirar = async () => {
        const quedan = new Map();
        const anotar = (clase, nombres) => {
          if (nombres.length > 0) quedan.set(clase, [...(quedan.get(clase) ?? []), ...nombres]);
        };
        const intentar = async (que, leerlo) => {
          if (fallaron.has(que)) return;
          try {
            await leerlo();
          } catch (error) {
            fallaron.add(que);
            noSePudo(que, error);
          }
        };
        // El árbol empezó limpio (la compuerta lo exige), así que todo lo que git ve ahora lo
        // escribió una corrida, también un archivo de nombre fijo que ya había escrito P.
        await intentar("los archivos del árbol", () => {
          anotar("archivos", archivosSueltos(arbol));
        });
        if (!huboCorrida) return quedan;
        await intentar("los procesos", () => {
          if (grupos.vivos.length === 0) return;
          const ahora = procesos();
          anotar(
            "procesos",
            grupos.vivos.flatMap((v) =>
              ahora
                // El mismo número en el mismo grupo que cuando el comando terminó.
                .filter((p) => p.pid === v.pid && p.grupo === v.grupo)
                .map(
                  (p) => `pid ${p.pid}, que dejó \`${v.de}\`: ${limpiarLinea(p.comando, secretos)}`,
                ),
            ),
          );
        });
        if (antes.contenedores) {
          await intentar("los contenedores", () => {
            const nuevos = (contenedores(docker) ?? []).filter(
              (id) => !antes.contenedores.includes(id),
            );
            anotar("contenedores", contenedoresDe(docker, nuevos, dondeMontan));
          });
        }
        for (const [variable, foto] of antes.postgres) {
          await intentar(`el Postgres de ${variable}`, async () => {
            const ahora = await fotoDeBase(arbol, env, variable);
            for (const clase of ["bases", "roles"]) {
              const habia = new Set(foto[clase]);
              anotar(
                clase,
                ahora[clase].filter((n) => !habia.has(n)).map((n) => `${n} (${variable})`),
              );
            }
            const sesiones = new Set(foto.sesiones.map((s) => s.id));
            anotar(
              "sesiones",
              ahora.sesiones
                .filter((s) => !sesiones.has(s.id))
                .map((s) => `${s.texto} (${variable})`),
            );
          });
        }
        return quedan;
      };
      const gracia = Number(ajuste("COMPUERTA_RESIDUOS_GRACIA_MS", String(GRACIA_MS)));
      const hasta = Date.now() + gracia;
      let quedan = await mirar();
      while (quedan.size > 0 && Date.now() < hasta) {
        await espera(PAUSA_MS);
        quedan = await mirar();
      }
      const hallazgos = [...quedan].map(([clase, nombres]) => ({
        tipo: "residuo",
        clave: clase,
        mensaje:
          `La corrida de las pruebas del PR dejó ${clase}:\n    ` +
          [
            ...nombres.slice(0, TOPE_DE_NOMBRES),
            ...(nombres.length > TOPE_DE_NOMBRES
              ? [`… y ${nombres.length - TOPE_DE_NOMBRES} más`]
              : []),
          ].join("\n    "),
      }));
      const postgresEntero =
        antes.postgres.size === POSTGRES.length &&
        POSTGRES.every((variable) => !fallaron.has(`el Postgres de ${variable}`));
      const archivosMirados = fallaron.has("los archivos del árbol") ? [] : ["archivos"];
      if (!huboCorrida) {
        return {
          rojos,
          hallazgos,
          informe:
            "Sin residuos: no corrió ninguna prueba del PR después de la foto, así que no se miró qué " +
            "dejan sus procesos, contenedores ni bases (lo que deje el resto de la suite no se mira); " +
            `se miraron ${archivosMirados.join(", ") || "nada"}; quedaron ${hallazgos.length} clase(s)`,
        };
      }
      const miradas = [
        ...(fallaron.has("los procesos") || grupos.errores.length > 0 ? [] : ["procesos"]),
        ...(antes.contenedores && !fallaron.has("los contenedores") ? ["contenedores"] : []),
        ...archivosMirados,
        ...(postgresEntero ? ["bases", "roles", "sesiones"] : []),
      ];
      const informe =
        `Sin residuos: se miraron ${miradas.join(", ")}; quedaron ${hallazgos.length} clase(s)` +
        (conBase ? "" : "; main no declara `pg`, así que no hay bases que mirar") +
        (antes.contenedores === null ? "; no hay docker, así que no hay contenedores" : "");
      return { rojos, hallazgos, informe };
    },
  };
}

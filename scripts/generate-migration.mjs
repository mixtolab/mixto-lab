// Genera una migración nueva sin pisar nada de lo que ya hay (ADR 0062).
//
// drizzle-kit numera la migración nueva con el `idx` del último del diario más uno, y escribe
// sin mirar si el archivo ya existe. El diario de main tiene saltos en los nombres (no hay 0022),
// así que ese número puede ser uno que ya existe (y pisar su foto de `meta/`), o uno libre pero
// menor que el de la última foto, con lo que la generación siguiente compararía contra la foto
// equivocada. La opción `migrations.prefix` de drizzle-kit solo ofrece prefijos fijos (índice,
// fecha, unix, ninguno): no hay uno que sea "el siguiente al mayor que existe".
//
// Este guion corre drizzle-kit sobre una COPIA de la carpeta de migraciones, toma lo que generó
// (el .sql, la foto y la entrada del diario), le pone el número siguiente al mayor que hay en
// cualquier parte y lo escribe en la carpeta real, solo creando archivos nuevos:
//   - el .sql y la foto se crean con "solo si no existe", nunca se abren sobre uno que ya está;
//   - lo que ya estaba en el diario tiene que quedar idéntico y solo se le agrega una entrada;
//   - si algo no cuadra, falla antes de escribir y la carpeta real queda como estaba.
//
// Uso (desde packages/db): pnpm --filter @mixto/db db:generate [--name <nombre>] [--custom]
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { journalProblems } from "./check-migrations.mjs";
import { entradasRotas } from "./check-migrations-fixed.mjs";

/** Lo que drizzle-kit imprime cuando el esquema ya está en las migraciones (versión fijada). */
const SIN_CAMBIOS = "No schema changes, nothing to migrate";
const ANCHO = 4;

export class GenerarError extends Error {}

const numeroDe = (nombre) => {
  const m = /^(\d+)_/.exec(nombre);
  return m ? Number(m[1]) : null;
};

/**
 * El número de la migración nueva: el siguiente al mayor que aparece en las entradas del diario,
 * en los .sql o en las fotos. No basta con que esté libre: tiene que ser mayor que todos, porque
 * drizzle-kit toma como "la anterior" la última foto por orden de nombre.
 */
export function proximoNumero(tags, archivosSql, fotos) {
  let mayor = -1;
  for (const nombre of [...tags, ...archivosSql, ...fotos]) {
    const n = numeroDe(nombre);
    if (n !== null && n > mayor) mayor = n;
  }
  const siguiente = mayor + 1;
  if (String(siguiente).length > ANCHO) {
    throw new GenerarError(
      `Ya no caben más migraciones con ${ANCHO} dígitos (siguiente: ${siguiente}). El orden por nombre que usa drizzle-kit dejaría de servir.`,
    );
  }
  return String(siguiente).padStart(ANCHO, "0");
}

const leerDiario = (carpeta) =>
  JSON.parse(readFileSync(join(carpeta, "meta", "_journal.json"), "utf8"));

const listar = (carpeta) => ({
  sql: readdirSync(carpeta).filter((f) => f.endsWith(".sql")),
  fotos: existsSync(join(carpeta, "meta"))
    ? readdirSync(join(carpeta, "meta")).filter((f) => f.endsWith("_snapshot.json"))
    : [],
});

/**
 * Escribe la migración nueva en `carpeta`. Todo lo que hace es crear: el .sql y la foto se abren
 * con la bandera "wx" (falla si ya existen) y el diario se reemplaza entero por un renombrado,
 * después de comprobar que sigue siendo el que se leyó. Si algo falla, quita solo lo que creó.
 * Nunca escribe sobre un archivo existente.
 */
export function escribirMigracion({
  carpeta,
  nombreSql,
  sql,
  nombreFoto,
  foto,
  diario,
  diarioLeido,
}) {
  const rutaSql = join(carpeta, nombreSql);
  const rutaFoto = join(carpeta, "meta", nombreFoto);
  const rutaDiario = join(carpeta, "meta", "_journal.json");
  const ocupados = [rutaSql, rutaFoto].filter((r) => existsSync(r));
  if (ocupados.length > 0) {
    throw new GenerarError(
      `No se escribe nada: ya existe ${ocupados.join(" y ")}. Una migración que ya está en main no se pisa (ADR 0048).`,
    );
  }
  const creados = [];
  const rutaTemporal = `${rutaDiario}.${process.pid}.nuevo`;
  try {
    writeFileSync(rutaSql, sql, { flag: "wx" });
    creados.push(rutaSql);
    writeFileSync(rutaFoto, foto, { flag: "wx" });
    creados.push(rutaFoto);
    if (readFileSync(rutaDiario, "utf8") !== diarioLeido) {
      throw new GenerarError(
        "El diario cambió mientras se generaba; no se escribe. Vuelve a correr.",
      );
    }
    writeFileSync(rutaTemporal, JSON.stringify(diario, null, 2), { flag: "wx" });
    creados.push(rutaTemporal);
    renameSync(rutaTemporal, rutaDiario);
  } catch (error) {
    for (const ruta of creados) rmSync(ruta, { force: true });
    throw error;
  }
}

/**
 * Genera la migración que falta para el esquema de `config` y la escribe en `carpeta`.
 * Devuelve `{ tag }`, o `{ tag: null }` si el esquema no trae cambios (no se escribe nada).
 * `config` es el archivo de configuración de drizzle-kit: tiene que leer su carpeta de salida de
 * `MIXTO_MIGRATIONS_OUT` cuando está puesta.
 */
export function generarMigracion({
  dbDir,
  config,
  carpeta,
  name,
  custom = false,
  log = console.log,
}) {
  const diarioLeido = readFileSync(join(carpeta, "meta", "_journal.json"), "utf8");
  const diarioAntes = JSON.parse(diarioLeido);
  const { sql: sqlAntes, fotos: fotosAntes } = listar(carpeta);

  const problemas = journalProblems(diarioAntes.entries, sqlAntes);
  if (problemas.length > 0) {
    throw new GenerarError(
      `El diario de migraciones está roto:\n${problemas.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  const ultima = diarioAntes.entries.at(-1);
  const fotoUltima = ultima ? `${ultima.tag.split("_")[0]}_snapshot.json` : null;
  const idFotoUltima = fotoUltima
    ? JSON.parse(readFileSync(join(carpeta, "meta", fotoUltima), "utf8")).id
    : null;

  const trabajo = mkdtempSync(join(tmpdir(), "mixto-generar-"));
  try {
    const copia = join(trabajo, "drizzle");
    cpSync(carpeta, copia, { recursive: true });
    const args = ["exec", "drizzle-kit", "generate", "--config", config];
    if (name) args.push("--name", name);
    if (custom) args.push("--custom");
    let salida;
    try {
      salida = execFileSync("pnpm", args, {
        cwd: dbDir,
        encoding: "utf8",
        // drizzle-kit le antepone "./" a lo que lee de la carpeta, así que la ruta va relativa.
        env: { ...process.env, MIXTO_MIGRATIONS_OUT: relative(dbDir, copia) },
      });
    } catch (error) {
      throw new GenerarError(
        `drizzle-kit falló; no se escribió nada.\n${error.stdout ?? ""}${error.stderr ?? ""}`,
      );
    }

    const diarioDespues = leerDiario(copia);
    if (diarioDespues.entries.length === diarioAntes.entries.length) {
      if (!salida.includes(SIN_CAMBIOS)) {
        throw new GenerarError(
          `drizzle-kit no generó nada y tampoco dijo que no hubiera cambios; no se escribió nada.\n${salida}`,
        );
      }
      log("El esquema no trae cambios: no se generó ninguna migración.");
      return { tag: null };
    }
    if (diarioDespues.entries.length !== diarioAntes.entries.length + 1) {
      throw new GenerarError(
        "drizzle-kit agregó más de una entrada al diario; no se escribió nada.",
      );
    }
    const rotas = entradasRotas(diarioAntes.entries, diarioDespues.entries);
    if (rotas.length > 0) {
      throw new GenerarError(
        `drizzle-kit cambió entradas que ya estaban en el diario (${rotas.map((e) => e.tag).join(", ")}); no se escribió nada.`,
      );
    }

    const nueva = diarioDespues.entries.at(-1);
    const [prefijoDrizzle, ...resto] = nueva.tag.split("_");
    const nombre = resto.join("_");
    const numero = proximoNumero(
      diarioAntes.entries.map((e) => e.tag),
      sqlAntes,
      fotosAntes,
    );
    const tag = `${numero}_${nombre}`;
    const sql = readFileSync(join(copia, `${nueva.tag}.sql`), "utf8");
    const foto = readFileSync(join(copia, "meta", `${prefijoDrizzle}_snapshot.json`), "utf8");
    if (idFotoUltima !== null && JSON.parse(foto).prevId !== idFotoUltima) {
      throw new GenerarError(
        "La foto nueva no parte de la foto de la última migración del diario; no se escribió nada.",
      );
    }
    const diario = { ...diarioDespues, entries: [...diarioAntes.entries, { ...nueva, tag }] };
    const problemasNuevos = journalProblems(diario.entries, [...sqlAntes, `${tag}.sql`]);
    if (problemasNuevos.length > 0) {
      throw new GenerarError(
        `El diario con la migración nueva quedaría roto; no se escribió nada:\n${problemasNuevos.map((p) => `  - ${p}`).join("\n")}`,
      );
    }
    escribirMigracion({
      carpeta,
      nombreSql: `${tag}.sql`,
      sql,
      nombreFoto: `${numero}_snapshot.json`,
      foto,
      diario,
      diarioLeido,
    });
    log(`Migración creada: ${tag}.sql (y su foto meta/${numero}_snapshot.json).`);
    return { tag };
  } finally {
    rmSync(trabajo, { recursive: true, force: true });
  }
}

/** Lee `--name <nombre>` y `--custom`; cualquier otra cosa se rechaza, no se pasa a ciegas. */
export function leerArgumentos(argv) {
  let name;
  let custom = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--custom") custom = true;
    else if (a === "--name" && argv[i + 1] !== undefined) name = argv[++i];
    else
      throw new GenerarError(`Argumento no admitido: ${a}. Se admite --name <nombre> y --custom.`);
  }
  if (name !== undefined && !/^[a-z0-9_]+$/.test(name)) {
    throw new GenerarError("El nombre solo puede llevar minúsculas, números y guion bajo.");
  }
  return { name, custom };
}

if (llamadoDirecto(import.meta.url)) {
  try {
    const dbDir = resolve(fileURLToPath(new URL("../packages/db", import.meta.url)));
    const { name, custom } = leerArgumentos(process.argv.slice(2));
    generarMigracion({
      dbDir,
      config: "drizzle.config.ts",
      carpeta: join(dbDir, "drizzle"),
      name,
      custom,
    });
  } catch (error) {
    if (error instanceof GenerarError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

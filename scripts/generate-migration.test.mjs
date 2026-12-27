import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { journalProblems } from "./check-migrations.mjs";
import {
  escribirMigracion,
  GenerarError,
  generarMigracion,
  leerArgumentos,
  proximoNumero,
} from "./generate-migration.mjs";

// Las pruebas corren drizzle-kit de verdad. El esquema de prueba vive dentro de packages/db para
// que `drizzle-orm` se resuelva desde sus node_modules; los datos son inventados.
const dbDir = fileURLToPath(new URL("../packages/db", import.meta.url));
let trabajo;
let config;
let esquema;

const tablas = (...nombres) =>
  `import { pgTable, text } from "drizzle-orm/pg-core";\n` +
  nombres
    .map((n) => `export const ${n} = pgTable("${n}", { id: text("id").primaryKey() });\n`)
    .join("");

const usarEsquema = (...nombres) => writeFileSync(esquema, tablas(...nombres));

/** Todos los archivos de una carpeta, con su contenido: para comparar antes y después. */
function foto(carpeta, base = carpeta, acum = new Map()) {
  for (const f of readdirSync(carpeta, { withFileTypes: true })) {
    const ruta = join(carpeta, f.name);
    if (f.isDirectory()) foto(ruta, base, acum);
    else acum.set(ruta.slice(base.length), readFileSync(ruta, "utf8"));
  }
  return acum;
}

before(() => {
  // Esta prueba corre drizzle-kit de verdad: sin las dependencias instaladas no se salta, falla y
  // lo dice (el trabajo del CI que la corre instala antes, ver .github/workflows/ci.yml).
  for (const paquete of ["drizzle-kit", "drizzle-orm"]) {
    if (!existsSync(join(dbDir, "node_modules", paquete))) {
      throw new Error(
        `Falta ${paquete} en packages/db/node_modules: corre "pnpm install --frozen-lockfile" antes de esta prueba.`,
      );
    }
  }
  trabajo = mkdtempSync(join(dbDir, "node_modules", ".tmp-generar-"));
  esquema = join(trabajo, "schema.ts");
  config = join(trabajo, "config.mjs");
  writeFileSync(
    config,
    `export default { dialect: "postgresql", schema: ${JSON.stringify(esquema)}, ` +
      `out: process.env.MIXTO_MIGRATIONS_OUT ?? "./drizzle" };\n`,
  );
});
after(() => rmSync(trabajo, { recursive: true, force: true }));

const generar = (carpeta, opciones = {}) =>
  generarMigracion({ dbDir, config, carpeta, log: () => {}, ...opciones });

/** Renombra una migración ya generada: arma los saltos de numeración que tiene el diario de main. */
function renumerar(carpeta, de, a) {
  const diarioRuta = join(carpeta, "meta", "_journal.json");
  const texto = readFileSync(diarioRuta, "utf8");
  const diario = JSON.parse(texto);
  const entrada = diario.entries.find((e) => e.tag.startsWith(`${de}_`));
  const nombre = entrada.tag.slice(de.length);
  entrada.tag = `${a}${nombre}`;
  writeFileSync(diarioRuta, JSON.stringify(diario, null, 2));
  renameSync(join(carpeta, `${de}${nombre}.sql`), join(carpeta, `${a}${nombre}.sql`));
  renameSync(
    join(carpeta, "meta", `${de}_snapshot.json`),
    join(carpeta, "meta", `${a}_snapshot.json`),
  );
}

/**
 * Una carpeta con tres migraciones cuyo diario salta nombres, como el de main (no hay 0022, la
 * entrada 20 es 0026): idx 0, 1 y 2 con los nombres 0000, 0002 y 0003.
 */
function carpetaConSaltos() {
  const carpeta = join(trabajo, `carpeta-${readdirSync(trabajo).length}`);
  mkdirSync(join(carpeta, "meta"), { recursive: true });
  writeFileSync(
    join(carpeta, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "postgresql", entries: [] }),
  );
  usarEsquema("alfa");
  generar(carpeta, { name: "uno" });
  usarEsquema("alfa", "beta");
  generar(carpeta, { name: "dos" });
  usarEsquema("alfa", "beta", "gamma");
  generar(carpeta, { name: "tres" });
  renumerar(carpeta, "0002", "0003");
  renumerar(carpeta, "0001", "0002");
  return carpeta;
}

test("la carpeta armada reproduce el choque: drizzle-kit crudo pisaría la foto 0003", () => {
  const carpeta = carpetaConSaltos();
  const copia = `${carpeta}-cruda`;
  cpSync(carpeta, copia, { recursive: true });
  usarEsquema("alfa", "beta", "gamma", "delta");
  execFileSync("pnpm", ["exec", "drizzle-kit", "generate", "--config", config, "--name", "cruda"], {
    cwd: dbDir,
    env: { ...process.env, MIXTO_MIGRATIONS_OUT: copia.slice(dbDir.length + 1) },
    stdio: "ignore",
  });
  const antes = readFileSync(join(carpeta, "meta", "0003_snapshot.json"), "utf8");
  const despues = readFileSync(join(copia, "meta", "0003_snapshot.json"), "utf8");
  assert.notEqual(despues, antes, "sin el guion, la foto 0003 de la carpeta se reescribe");
});

test("saca el número siguiente al mayor, con su foto, sin tocar nada de lo que había", () => {
  const carpeta = carpetaConSaltos();
  const antes = foto(carpeta);
  usarEsquema("alfa", "beta", "gamma", "delta");
  const { tag } = generar(carpeta, { name: "cuatro" });
  assert.equal(tag, "0004_cuatro");

  const despues = foto(carpeta);
  for (const [ruta, contenido] of antes) {
    if (ruta === "/meta/_journal.json") continue;
    assert.equal(despues.get(ruta), contenido, `${ruta} cambió`);
  }
  assert.deepEqual([...despues.keys()].filter((r) => !antes.has(r)).sort(), [
    "/0004_cuatro.sql",
    "/meta/0004_snapshot.json",
  ]);
  const diarioAntes = JSON.parse(antes.get("/meta/_journal.json"));
  const diarioDespues = JSON.parse(despues.get("/meta/_journal.json"));
  assert.deepEqual(diarioDespues.entries.slice(0, 3), diarioAntes.entries);
  assert.equal(diarioDespues.entries.length, 4);
  assert.equal(diarioDespues.entries[3].tag, "0004_cuatro");
  assert.equal(diarioDespues.entries[3].idx, 3);
  assert.deepEqual(
    journalProblems(
      diarioDespues.entries,
      readdirSync(carpeta).filter((f) => f.endsWith(".sql")),
    ),
    [],
  );

  // La migración trae solo el cambio nuevo, y su foto parte de la anterior.
  const sql = despues.get("/0004_cuatro.sql");
  assert.match(sql, /CREATE TABLE "delta"/);
  assert.doesNotMatch(sql, /alfa|beta|gamma/);
  const nueva = JSON.parse(despues.get("/meta/0004_snapshot.json"));
  assert.equal(nueva.prevId, JSON.parse(despues.get("/meta/0003_snapshot.json")).id);
});

test("dos migraciones seguidas: cada una trae solo su cambio y su número es el siguiente", () => {
  const carpeta = carpetaConSaltos();
  usarEsquema("alfa", "beta", "gamma", "delta");
  assert.equal(generar(carpeta, { name: "cuatro" }).tag, "0004_cuatro");
  usarEsquema("alfa", "beta", "gamma", "delta", "epsilon");
  assert.equal(generar(carpeta, { name: "cinco" }).tag, "0005_cinco");
  const sql = readFileSync(join(carpeta, "0005_cinco.sql"), "utf8");
  assert.match(sql, /CREATE TABLE "epsilon"/);
  assert.doesNotMatch(sql, /delta/);
});

test("un número mayor en las fotos o en los .sql, aunque no esté en el diario, se respeta", () => {
  assert.equal(
    proximoNumero(
      ["0000_a", "0002_b"],
      ["0000_a.sql", "0002_b.sql"],
      ["0000_snapshot.json", "0007_snapshot.json"],
    ),
    "0008",
  );
  assert.equal(proximoNumero(["0000_a"], ["0000_a.sql", "0009_x.sql"], []), "0010");
  assert.equal(proximoNumero([], [], []), "0000");
  assert.throws(() => proximoNumero(["9999_a"], [], []), GenerarError);
});

test("sin cambios en el esquema no escribe nada", () => {
  const carpeta = carpetaConSaltos();
  const antes = foto(carpeta);
  usarEsquema("alfa", "beta", "gamma");
  assert.equal(generar(carpeta, { name: "nada" }).tag, null);
  assert.deepEqual(foto(carpeta), antes);
});

test("si drizzle-kit falla, no escribe nada", () => {
  const carpeta = carpetaConSaltos();
  const antes = foto(carpeta);
  writeFileSync(esquema, "esto no es typescript {{{");
  assert.throws(() => generar(carpeta, { name: "rota" }), GenerarError);
  assert.deepEqual(foto(carpeta), antes);
});

test("un diario roto no se toca", () => {
  const carpeta = carpetaConSaltos();
  rmSync(join(carpeta, "0003_tres.sql"));
  const antes = foto(carpeta);
  usarEsquema("alfa", "beta", "gamma", "delta");
  assert.throws(() => generar(carpeta, { name: "cuatro" }), /diario/);
  assert.deepEqual(foto(carpeta), antes);
});

// La guarda de escritura: con el número "mayor + 1" no debería chocar nunca, así que se prueba
// aparte, con un destino que ya existe.
function preparar(carpeta) {
  const diarioLeido = readFileSync(join(carpeta, "meta", "_journal.json"), "utf8");
  const diario = JSON.parse(diarioLeido);
  diario.entries.push({
    idx: 3,
    version: "7",
    when: Number.MAX_SAFE_INTEGER,
    tag: "0003_tres",
    breakpoints: true,
  });
  return { carpeta, diario, diarioLeido };
}

test("intentar escribir sobre el .sql de una migración existente falla y no escribe nada", () => {
  const carpeta = carpetaConSaltos();
  const antes = foto(carpeta);
  assert.throws(
    () =>
      escribirMigracion({
        ...preparar(carpeta),
        nombreSql: "0003_tres.sql",
        sql: "-- otra cosa",
        nombreFoto: "0009_snapshot.json",
        foto: "{}",
      }),
    /No se escribe nada/,
  );
  assert.deepEqual(foto(carpeta), antes);
});

test("intentar escribir sobre la foto de una migración existente falla y no escribe nada", () => {
  const carpeta = carpetaConSaltos();
  const antes = foto(carpeta);
  assert.throws(
    () =>
      escribirMigracion({
        ...preparar(carpeta),
        nombreSql: "0009_nueva.sql",
        sql: "-- nueva",
        nombreFoto: "0003_snapshot.json",
        foto: "{}",
      }),
    /No se escribe nada/,
  );
  assert.deepEqual(foto(carpeta), antes);
});

test("si el diario cambió mientras tanto, quita lo que creó y no toca el diario", () => {
  const carpeta = carpetaConSaltos();
  const base = preparar(carpeta);
  const ajeno = JSON.parse(base.diarioLeido);
  ajeno.entries.push({ idx: 3, version: "7", when: 1, tag: "0003_ajena", breakpoints: true });
  writeFileSync(join(carpeta, "meta", "_journal.json"), JSON.stringify(ajeno, null, 2));
  const antes = foto(carpeta);
  assert.throws(
    () =>
      escribirMigracion({
        ...base,
        nombreSql: "0009_nueva.sql",
        sql: "-- nueva",
        nombreFoto: "0009_snapshot.json",
        foto: "{}",
      }),
    /cambió mientras se generaba/,
  );
  assert.deepEqual(foto(carpeta), antes);
});

test("los argumentos: solo --name y --custom, y un nombre sin caracteres raros", () => {
  assert.deepEqual(leerArgumentos(["--name", "agrega_algo", "--custom"]), {
    name: "agrega_algo",
    custom: true,
  });
  assert.deepEqual(leerArgumentos([]), { name: undefined, custom: false });
  assert.throws(() => leerArgumentos(["--out", "x"]), GenerarError);
  assert.throws(() => leerArgumentos(["--name", "../x"]), GenerarError);
  assert.throws(() => leerArgumentos(["--name"]), GenerarError);
});

/**
 * Una fuente de verdad para los recorridos que ejecutan consultas: un esquema y una cuenta que
 * solo lee, en el Postgres de los recorridos, y la conexión que la usa, creada por la API como
 * lo haría la pantalla. Las cuentas, claves y datos son inventados.
 */
import { closeDatabase, createDatabase } from "@mixto/db";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";
import { ESPACIO } from "./helpers";

export interface Fuente {
  /** El nombre de la cuenta y del esquema, que son el mismo. */
  readonly nombre: string;
  readonly clave: string;
}

async function enLaFuente(run: (db: ReturnType<typeof createDatabase>) => Promise<void>) {
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    await run(db);
  } finally {
    await closeDatabase(db);
  }
}

/**
 * Crea el esquema y la cuenta, la cuenta con ese esquema como el de búsqueda, y las tablas que
 * se pidan (cada una como `create table <nombre> as <consulta>`). La cuenta solo puede leerlas.
 */
export async function crearFuente(fuente: Fuente, tablas: Record<string, string>): Promise<void> {
  await borrarFuente(fuente);
  await enLaFuente(async (db) => {
    const role = sql.identifier(fuente.nombre);
    const schema = sql.identifier(fuente.nombre);
    // Una orden de definición no admite parámetros: la clave es una constante de la prueba.
    await db.execute(sql`create role ${role} login password ${sql.raw(`'${fuente.clave}'`)}`);
    await db.execute(sql`create schema ${schema}`);
    await db.execute(sql`alter role ${role} set search_path = ${schema}`);
    await db.execute(sql`grant usage on schema ${schema} to ${role}`);
    for (const [tabla, consulta] of Object.entries(tablas)) {
      const table = sql`${schema}.${sql.identifier(tabla)}`;
      await db.execute(sql`create table ${table} as ${sql.raw(consulta)}`);
      await db.execute(sql`grant select on ${table} to ${role}`);
    }
  });
}

/** Cambia la fuente como lo haría su dueño, con una orden de definición (para las pruebas). */
export async function cambiarFuente(fuente: Fuente, orden: string): Promise<void> {
  await enLaFuente(async (db) => {
    await db.execute(sql`set search_path to ${sql.identifier(fuente.nombre)}`);
    await db.execute(sql.raw(orden));
  });
}

/**
 * Suma a la fuente `esquemas` esquemas (`<nombre>_00`, `<nombre>_01`…) con `porEsquema` tablas
 * vacías cada uno (`tabla_0000`…, numeradas de corrido) y ocho columnas. La cuenta de la fuente
 * puede leerlas todas. Se arma con una sola orden: mil tablas no son mil idas y vueltas.
 */
export async function crearTablasMasivas(
  fuente: Fuente,
  tamano: { esquemas: number; porEsquema: number },
): Promise<void> {
  await enLaFuente(async (db) => {
    // El cuerpo de `do` es un texto: no admite parámetros. El nombre es una constante de la prueba.
    const nombre = sql.raw(`'${fuente.nombre}'`);
    await db.execute(sql`
      do $armar$
      declare
        e int; t int; esquema text;
      begin
        for e in 0..${sql.raw(String(tamano.esquemas - 1))} loop
          esquema := ${nombre} || '_' || lpad(e::text, 2, '0');
          execute format('create schema %I', esquema);
          execute format('grant usage on schema %I to %I', esquema, ${nombre});
          for t in 0..${sql.raw(String(tamano.porEsquema - 1))} loop
            execute format(
              'create table %I.%I (id int, nombre text, monto numeric, fecha date, estado text, region text, nota text, creada timestamptz)',
              esquema, 'tabla_' || lpad((e * ${sql.raw(String(tamano.porEsquema))} + t)::text, 4, '0'));
          end loop;
          execute format('grant select on all tables in schema %I to %I', esquema, ${nombre});
        end loop;
      end
      $armar$`);
  });
}

/** Agrega una tabla vacía a uno de los esquemas de `crearTablasMasivas`. */
export async function agregarTabla(fuente: Fuente, esquema: string, tabla: string): Promise<void> {
  await enLaFuente(async (db) => {
    const table = sql`${sql.identifier(esquema)}.${sql.identifier(tabla)}`;
    await db.execute(sql`create table ${table} (id int, nombre text)`);
    await db.execute(sql`grant select on ${table} to ${sql.identifier(fuente.nombre)}`);
  });
}

export async function borrarTabla(esquema: string, tabla: string): Promise<void> {
  await enLaFuente(async (db) => {
    await db.execute(sql`drop table if exists ${sql.identifier(esquema)}.${sql.identifier(tabla)}`);
  });
}

export async function borrarFuente(fuente: Fuente): Promise<void> {
  await enLaFuente(async (db) => {
    const extras = await db.execute<{ nspname: string }>(
      sql`select nspname from pg_namespace where nspname like ${`${fuente.nombre}\\_%`}`,
    );
    for (const { nspname } of extras.rows) {
      await db.execute(sql`drop schema if exists ${sql.identifier(nspname)} cascade`);
    }
    await db.execute(sql`drop schema if exists ${sql.identifier(fuente.nombre)} cascade`);
    await db.execute(sql`drop role if exists ${sql.identifier(fuente.nombre)}`);
  });
}

/** Crea por la API una conexión de Postgres con la cuenta de la fuente. Devuelve su id. */
export async function conectarFuente(
  request: APIRequestContext,
  fuente: Fuente,
  nombreDeLaConexion: string,
): Promise<string> {
  const servidor = new URL(ADMIN_DATABASE_URL);
  const creada = await request.post(`/api/w/${ESPACIO.direccion}/connections`, {
    data: {
      name: nombreDeLaConexion,
      connectorId: "postgres",
      config: {
        host: servidor.hostname,
        port: Number(servidor.port || "5432"),
        database: decodeURIComponent(servidor.pathname.slice(1)) || "postgres",
        user: fuente.nombre,
        password: fuente.clave,
        sslMode: "disable",
      },
    },
  });
  expect(creada.status()).toBe(201);
  const { connection } = (await creada.json()) as { connection: { id: string } };
  return connection.id;
}

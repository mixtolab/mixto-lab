/**
 * A real source for the walkthroughs that run queries: a schema and an account that only reads, in
 * the walkthroughs' Postgres, and the connection that uses it, created through the API as the
 * screen would do it. The accounts, passwords and data are made up.
 */
import { closeDatabase, createDatabase } from "@mixto/db";
import type { APIRequestContext } from "@playwright/test";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";
import { ESPACIO } from "./helpers";

export interface Fuente {
  /** The name of the account and of the schema, which are the same. */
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
 * Creates the schema and the account, the account with that schema as its search one, and the
 * tables asked for (each one as `create table <name> as <query>`). The account can only read them.
 */
export async function crearFuente(fuente: Fuente, tablas: Record<string, string>): Promise<void> {
  await borrarFuente(fuente);
  await enLaFuente(async (db) => {
    const role = sql.identifier(fuente.nombre);
    const schema = sql.identifier(fuente.nombre);
    // A definition statement does not admit parameters: the password is a constant of the test.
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

/** Changes the source as its owner would, with a definition statement (for the tests). */
export async function cambiarFuente(fuente: Fuente, orden: string): Promise<void> {
  await enLaFuente(async (db) => {
    await db.execute(sql`set search_path to ${sql.identifier(fuente.nombre)}`);
    await db.execute(sql.raw(orden));
  });
}

/**
 * Adds to the source `esquemas` schemas (`<name>_00`, `<name>_01`…) with `porEsquema` empty tables
 * each (`tabla_0000`…, numbered consecutively) and eight columns. The source account can read them
 * all. It is built with a single statement: a thousand tables are not a thousand round trips.
 */
export async function crearTablasMasivas(
  fuente: Fuente,
  tamano: { esquemas: number; porEsquema: number },
): Promise<void> {
  await enLaFuente(async (db) => {
    // The body of `do` is a text: it admits no parameters. The name is a constant of the test.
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

/** Adds an empty table to one of the schemas of `crearTablasMasivas`. */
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

/** Creates through the API a Postgres connection with the source account. Returns its id. */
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

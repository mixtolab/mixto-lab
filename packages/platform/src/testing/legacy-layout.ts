/**
 * El formato anterior del almacén de materialización (ADR 0064), armado a mano para las pruebas de
 * la conversión: las tablas eran del espacio, en un esquema y con un rol por espacio. Se arma con
 * las mismas sentencias con que lo armaba la app. Solo para pruebas.
 */
import { type Database, materialization } from "@mixto/db";
import { sql as raw } from "drizzle-orm";
import type { PostgresMaterializationStore } from "../materialization/postgres";
import type { StoreOwner } from "../materialization/types";

/**
 * Una tabla del formato anterior: su nombre, la conexión que la cargó (o nadie, una tabla sin
 * fila en la cuenta) y cuántas filas tiene. Sus columnas son `n` (de 1 en adelante) y `etiqueta`.
 */
export interface LegacyTableFixture {
  readonly name: string;
  readonly owner: StoreOwner | null;
  readonly rows: number;
}

/**
 * Arma el lugar de un espacio como lo dejaba la app antes del ADR 0064: el rol del espacio, con
 * su entrada y su permiso de conexión (en una sola sentencia, ver ADR 0053), el esquema del
 * espacio con sus tablas, y el permiso de leerlas todas. Cada tabla con dueña tiene su fila en la
 * cuenta. Devuelve el rol, que es del servidor entero: quien llama lo borra al final.
 */
export async function buildLegacyLayout(
  db: Database,
  store: PostgresMaterializationStore,
  workspaceId: string,
  tables: readonly LegacyTableFixture[],
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema, role } = await store.legacyPlaceOf(workspaceId);
  const database = String((await sql("select current_database() as name")).rows[0]?.name);
  await sql(
    `create role "${role}" with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password 'clave-de-prueba'; grant connect on database "${database}" to "${role}"`,
  );
  await sql(`create schema "${schema}"`);
  await sql(`grant usage on schema "${schema}" to "${role}"`);
  for (const table of tables) {
    await sql(`create table "${schema}"."${table.name}" (n integer, etiqueta text)`);
    await sql(
      `insert into "${schema}"."${table.name}" select g, 'fila ' || g from generate_series(1, $1::int) g`,
      [table.rows],
    );
    if (table.owner !== null) {
      await db.insert(materialization).values({
        workspaceId,
        connectionId: table.owner.connectionId,
        tableName: table.name,
        status: "ready",
        columns: { schemaVersion: 1, columns: [] },
        rowCount: table.rows,
        refreshedAt: new Date(),
      });
    }
  }
  await sql(`grant select on all tables in schema "${schema}" to "${role}"`);
  return role;
}

/**
 * Lo que hacía una instancia con el código anterior antes de cargar o de leer, con las mismas
 * sentencias: prepara el lugar del espacio si falta, su rol y su esquema, aunque ya se hubieran
 * retirado. Devuelve el rol del espacio, para borrarlo al final.
 */
export async function prepareWithLegacyFormat(
  db: Database,
  store: PostgresMaterializationStore,
  workspaceId: string,
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema, role } = await store.legacyPlaceOf(workspaceId);
  const known = await sql("select 1 from pg_roles where rolname = $1", [role]);
  if (known.rowCount === 0) {
    const database = String((await sql("select current_database() as name")).rows[0]?.name);
    await sql(
      `create role "${role}" with login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password 'clave-de-prueba'; grant connect on database "${database}" to "${role}"`,
    );
  }
  await sql(`create schema if not exists "${schema}"`);
  await sql(`grant usage on schema "${schema}" to "${role}"`);
  return role;
}

/**
 * Lo que hacía una instancia con el código anterior al cargar una tabla, con las mismas
 * sentencias: prepara el lugar del espacio si falta (`prepareWithLegacyFormat`), pone la tabla en
 * el esquema del espacio en lugar de la que hubiera con ese nombre, y deja su fila lista en la
 * cuenta. Sirve para probar que una instancia así, corriendo a la vez que el formato nuevo, no
 * deja nada perdido. Devuelve el rol del espacio, para borrarlo al final.
 */
export async function loadWithLegacyFormat(
  db: Database,
  store: PostgresMaterializationStore,
  owner: StoreOwner,
  table: string,
  rows: number,
): Promise<string> {
  const sql = (text: string, values: unknown[] = []) => db.$client.query(text, values);
  const { schema } = await store.legacyPlaceOf(owner.workspaceId);
  const role = await prepareWithLegacyFormat(db, store, owner.workspaceId);
  await sql(`drop table if exists "${schema}"."${table}"`);
  await sql(`create table "${schema}"."${table}" (n integer, etiqueta text)`);
  await sql(
    `insert into "${schema}"."${table}" select g, 'recarga ' || g from generate_series(1, $1::int) g`,
    [rows],
  );
  await sql(`grant select on "${schema}"."${table}" to "${role}"`);
  const loaded = {
    status: "ready" as const,
    columns: { schemaVersion: 1, columns: [] },
    rowCount: rows,
    loadId: raw`gen_random_uuid()`,
    loadStartedAt: raw`clock_timestamp()`,
    refreshedAt: raw`clock_timestamp()`,
  };
  await db
    .insert(materialization)
    .values({
      workspaceId: owner.workspaceId,
      connectionId: owner.connectionId,
      tableName: table,
      ...loaded,
    })
    .onConflictDoUpdate({
      target: [materialization.workspaceId, materialization.tableName],
      set: loaded,
    });
  return role;
}

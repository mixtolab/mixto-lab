/**
 * Varias limpiezas de los recorridos a la vez (ADR 0115), con una base de prueba y el
 * almacén de verdad. Postgres no serializa dos cambios de la misma fila de un catálogo: dos
 * limpiezas que quitan permisos sobre la misma base fallaban con "tuple concurrently updated"
 * (XX000), o con "role does not exist" si una borraba el rol que la otra acababa de leer.
 *
 * La carrera no se deja a la suerte del reloj: la prueba tiene tomada la tabla `connection`, que
 * toda limpieza lee primero, lanza las limpiezas, espera el hecho de que ninguna pasó de ahí y la
 * suelta. Todas arrancan juntas desde el mismo punto, sin dormir ni medir tiempo. Sin el candado de
 * las limpiezas, cada ronda falla (medido, ver el ADR). Los datos son inventados.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { closeDatabase, connection, createDatabase, type Database } from "@mixto/db";
import {
  createTestDatabase,
  SERVER_LOCK_APPLICATION_NAME,
  type TestDatabase,
  testDatabaseAdminUrl,
  withServerLock,
} from "@mixto/db/testing";
import { createPostgresMaterializationStore, materializationRoleSecret } from "@mixto/platform";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLEANUP_LOCK, dropReaderStoresIn } from "../e2e/limpieza";
import { insertWorkspace } from "./server/test-helpers";

const secret = randomBytes(24).toString("hex");
let a: TestDatabase;
let b: TestDatabase;
const created = new Set<string>();

/** Cuántas limpiezas salen juntas sobre una base. */
const TOGETHER = 3;
/** Cuántas rondas: cada una arma sus roles y los borra. */
const ROUNDS = 5;

/** Una conexión con una tabla cargada: deja su esquema y su rol. Devuelve el rol. */
async function loaded(t: TestDatabase, withRow: boolean): Promise<string> {
  const workspaceId = await insertWorkspace(t.db, `ws-${randomUUID().slice(-8)}`, "LIM");
  const id = randomUUID();
  if (withRow) {
    await t.db.insert(connection).values({
      id,
      workspaceId,
      name: `Ventas ${id.slice(-6)}`,
      connectorId: "files",
      settingsVersion: 1,
      config: {},
    });
  }
  const store = createPostgresMaterializationStore({
    pool: t.db.$client,
    databaseUrl: t.url,
    roleSecret: materializationRoleSecret(secret),
    readerPoolMax: 1,
  });
  try {
    await store.replaceTable({
      workspaceId,
      connectionId: id,
      table: "ventas",
      columns: [{ name: "id", type: "integer" }],
      rows: [[[1]]],
    });
    const place = await store.placeOf({ workspaceId, connectionId: id });
    created.add(place.role);
    return place.role;
  } finally {
    await store.close();
  }
}

/** Roles que lo que quedó de una ronda: unos con su fila y otros sin ella (los dos caminos). */
async function arm(t: TestDatabase): Promise<string[]> {
  const roles: string[] = [];
  for (const withRow of [false, false, false, true]) roles.push(await loaded(t, withRow));
  return roles;
}

async function rolesPresent(names: string[]): Promise<string[]> {
  const admin: Database = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  try {
    const result = await admin.execute<{ rolname: string }>(
      sql`select rolname from pg_roles where rolname = any(string_to_array(${names.join(",")}, ',')) order by 1`,
    );
    return result.rows.map((row) => row.rolname);
  } finally {
    await closeDatabase(admin);
  }
}

/** Cuántas sesiones esperan un candado: el de una tabla de la base, o el de las limpiezas. */
async function waiting(t: TestDatabase, other: TestDatabase[] = []): Promise<number> {
  const names = [t, ...other].map((one) => new URL(one.url).pathname.slice(1));
  const result = await t.db.execute<{ n: number }>(sql`
    select count(*)::int as n from pg_stat_activity
    where wait_event_type = 'Lock'
      and (datname = any(string_to_array(${names.join(",")}, ','))
           or application_name = ${SERVER_LOCK_APPLICATION_NAME})`);
  return result.rows[0]?.n ?? 0;
}

/** Espera un hecho (no un tiempo): vuelve a mirar hasta que se cumple. El límite es el de la prueba. */
async function until(fact: () => Promise<boolean>): Promise<void> {
  while (!(await fact())) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Toma la tabla `connection` de la base: ninguna limpieza pasa de leerla hasta que se suelte. */
async function holdConnectionTable(t: TestDatabase) {
  const client = await t.db.$client.connect();
  await client.query("begin");
  await client.query("lock table connection in access exclusive mode");
  return {
    async release() {
      try {
        await client.query("commit");
      } finally {
        client.release();
      }
    },
  };
}

beforeAll(async () => {
  a = await createTestDatabase();
  b = await createTestDatabase();
});

afterAll(async () => {
  await a?.drop();
  await b?.drop();
  const admin = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  for (const role of created) await admin.execute(sql.raw(`drop role if exists "${role}"`));
  await closeDatabase(admin);
});

function failuresOf(results: PromiseSettledResult<void>[]): string[] {
  return results.flatMap((result) => {
    if (result.status === "fulfilled") return [];
    const error: unknown = result.reason;
    if (!(error instanceof Error)) return [String(error)];
    const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
    return [`${error.message.split("\n")[0]}${cause}`];
  });
}

describe("varias limpiezas a la vez", () => {
  // Cada ronda arma sus roles y lanza las limpiezas juntas: con dos conexiones por limpieza y los
  // roles que se arman, es trabajo de varios segundos con la máquina cargada (ADR 0042, punto 2).
  it("salen juntas sobre la misma base y ninguna falla, ronda tras ronda", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const roles = await arm(a);
      const hold = await holdConnectionTable(a);
      let results: PromiseSettledResult<void>[];
      try {
        const cleaning = Array.from({ length: TOGETHER }, () => dropReaderStoresIn(a.url, secret));
        // El hecho: todas ya están esperando algo (la tabla o el candado de las limpiezas).
        await until(async () => (await waiting(a)) >= TOGETHER);
        const settled = Promise.allSettled(cleaning);
        await hold.release();
        results = await settled;
      } catch (error) {
        await hold.release().catch(() => {});
        throw error;
      }
      expect(failuresOf(results), `ronda ${round}`).toEqual([]);
      expect(await rolesPresent(roles), `ronda ${round}`).toEqual([]);
    }
  }, 60_000);

  it("salen juntas sobre dos bases del mismo servidor y ninguna falla", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const roles = [...(await arm(a)), ...(await arm(b))];
      const holds = [await holdConnectionTable(a), await holdConnectionTable(b)];
      let results: PromiseSettledResult<void>[];
      try {
        const cleaning = [a, b].flatMap((one) => [dropReaderStoresIn(one.url, secret)]);
        await until(async () => (await waiting(a, [b])) >= cleaning.length);
        const settled = Promise.allSettled(cleaning);
        for (const hold of holds) await hold.release();
        results = await settled;
      } catch (error) {
        for (const hold of holds) await hold.release().catch(() => {});
        throw error;
      }
      expect(failuresOf(results), `ronda ${round}`).toEqual([]);
      expect(await rolesPresent(roles), `ronda ${round}`).toEqual([]);
    }
  }, 60_000);

  it("una limpieza espera su turno mientras otra tiene el candado, y después borra", async () => {
    const roles = await arm(a);
    let finished = false;
    let during: string[] = [];
    let cleaning: Promise<void> = Promise.resolve();
    await withServerLock(a.url, CLEANUP_LOCK, async () => {
      cleaning = dropReaderStoresIn(a.url, secret).then(() => {
        finished = true;
      });
      // El hecho: la limpieza llegó al candado y espera. Si no tuviera que esperarlo, terminaría.
      await until(async () => {
        if (finished) return true;
        const result = await a.db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where application_name = ${SERVER_LOCK_APPLICATION_NAME}
            and wait_event_type = 'Lock' and wait_event = 'advisory'`);
        return (result.rows[0]?.n ?? 0) > 0;
      });
      expect(finished, "la limpieza terminó sin esperar el candado").toBe(false);
      during = await rolesPresent(roles);
    });
    // Al soltarse el candado, la limpieza sigue y termina.
    await cleaning;
    expect(during).toEqual([...roles].sort());
    expect(await rolesPresent(roles)).toEqual([]);
  }, 60_000);
});

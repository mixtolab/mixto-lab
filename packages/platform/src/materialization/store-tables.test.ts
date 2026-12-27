/**
 * Las tablas con que se ordena el almacén se crean al usarlo por primera vez, fuera de todo
 * candado. Si otra instancia las crea a la vez, la base puede contestar con un error que depende
 * del paso en que la alcanzó, y el almacén decide por lo que quedó (ADR 0180). Aquí se provoca el
 * caso que la lista de errores de antes no cubría (42710), sin depender de la carga ni de la caché
 * del catálogo (ADR 0188).
 *
 * Los datos son inventados.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createLogger } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { createTestDatabase, raceInTheGap, testDatabaseAdminUrl } from "@mixto/db/testing";
import { describe, expect, it } from "vitest";
import {
  createPostgresMaterializationStore,
  GONE_TABLE,
  LOAD_SCHEMA,
  LOCK_TABLE,
  type PostgresMaterializationStore,
  RETIRED_TABLE,
} from "./postgres";

const silent = createLogger({ sink: () => {} });
const roleSecret = new Uint8Array(randomBytes(32));
const TIMEOUT_MS = 60_000;
const LOCKS = `"${LOAD_SCHEMA}"."${LOCK_TABLE}"`;

describe("las tablas con que se ordena el almacén", () => {
  // Una sesión de la prueba crea la tabla de los candados sin confirmar, y la instancia crea las
  // tablas: `raceInTheGap` la frena entre mirar el nombre de la tabla y escribir su tipo, confirma
  // la otra creación y la suelta. La base le contesta «type already exists» (42710). El freno no
  // depende de la caché del catálogo de la instancia (ADR 0188).
  it(
    "una instancia que crea las tablas mientras otra las confirma entre medio sigue y deja las de la otra",
    async () => {
      const t = await createTestDatabase();
      const app = createDatabase(t.url, { poolMax: 1 });
      const monitor = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
      const owner = { workspaceId: randomUUID(), connectionId: randomUUID() };
      const store: PostgresMaterializationStore = createPostgresMaterializationStore({
        pool: app.$client,
        databaseUrl: t.url,
        roleSecret,
        logger: silent,
      });
      try {
        await t.db.$client.query(`create schema "${LOAD_SCHEMA}"`);
        const race = await raceInTheGap({
          db: t.db,
          monitor,
          instance: app,
          theirs: async (creator) => {
            await creator.query(`create table ${LOCKS} (name text primary key)`);
            const created = await creator.query<{ oid: string }>(
              "select $1::regclass::oid::text as oid",
              [LOCKS],
            );
            return created.rows[0]?.oid;
          },
          run: () => store.dropConnection(owner),
        });

        // Chocó en el hueco (`raceInTheGap` lo comprueba) y siguió por lo que quedó: la operación
        // termina y la tabla de los candados es la de la otra.
        expect(race.failures.map((failure) => failure.message)).toContain(
          `type "${LOCK_TABLE}" already exists`,
        );
        expect(race.outcome).toEqual({ status: "fulfilled", value: undefined });
        const tables = await t.db.$client.query<{ name: string; oid: string }>(
          `select relname as name, oid::text as oid from pg_class
            where relnamespace = to_regnamespace($1) and relkind = 'r' order by relname`,
          [`"${LOAD_SCHEMA}"`],
        );
        expect(tables.rows.map((row) => row.name)).toEqual(
          [GONE_TABLE, LOCK_TABLE, RETIRED_TABLE].sort(),
        );
        expect(race.theirs).toEqual(expect.any(String));
        expect(tables.rows.find((row) => row.name === LOCK_TABLE)?.oid).toBe(race.theirs);
      } finally {
        await store.close();
        await closeDatabase(app);
        await closeDatabase(monitor);
        await t.drop();
      }
    },
    TIMEOUT_MS,
  );
});

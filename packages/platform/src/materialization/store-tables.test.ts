/**
 * The tables with which the store orders itself are created on first using it, outside any lock. If
 * another instance creates them at once, the database may answer with an error that depends on the
 * step at which it caught it, and the store decides by what was left (ADR 0180). Here the case the
 * earlier list of errors did not cover (42710) is provoked, without depending on load or the
 * catalog cache (ADR 0188).
 *
 * The data is made up.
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
  // A test session creates the locks table without committing, and the instance creates the tables:
  // `raceInTheGap` brakes it between looking at the table name and writing its type, commits the
  // other creation and releases it. The database answers «type already exists» (42710). The brake
  // does not depend on the instance's catalog cache (ADR 0188).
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

        // It collided in the gap (`raceInTheGap` checks it) and went on with what was left: the
        // operation finishes and the locks table is the other's.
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

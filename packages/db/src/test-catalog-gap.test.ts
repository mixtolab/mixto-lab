/**
 * `raceInTheGap` (ADR 0188): it takes the creation to the gap even if the instance's catalog cache
 * is empty, and when it does not arrive, or arrives and does not collide, it says so with what the
 * database showed.
 *
 * The data is made up.
 */
import { describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { createTestDatabase, raceInTheGap, testDatabaseAdminUrl } from "./test-database";

const TIMEOUT_MS = 60_000;
const WAIT = { timeout: 25_000, interval: 50 };
/**
 * What waits for an instance that does not reach the brake to be given up on, in the failure ones.
 */
const SHORT_REACH_MS = 2_000;
const CREATE = "create table if not exists s.t (name text primary key)";

/** True if process `pid` waits for a lock on `relation` (a number of `pg_class`). */
async function waitsOn(monitor: Database, pid: number, relation: number): Promise<boolean> {
  const result = await monitor.$client.query<{ found: boolean }>(
    `select exists (select 1 from pg_locks where pid = $1 and relation = $2 and not granted) as found`,
    [pid, relation],
  );
  return result.rows[0]?.found === true;
}

/**
 * Prepares a database with the schema `s` and a table `gate`, the instance (a one-connection pool)
 * and a connection that looks from another database. It closes everything on finishing.
 */
async function withInstance(
  work: (setup: {
    t: Awaited<ReturnType<typeof createTestDatabase>>;
    instance: Database;
    monitor: Database;
  }) => Promise<void>,
): Promise<void> {
  const t = await createTestDatabase({ migrate: false });
  const instance = createDatabase(t.url, { poolMax: 1 });
  const monitor = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
  try {
    await t.db.$client.query("create schema s");
    await t.db.$client.query("create table gate (n int)");
    await work({ t, instance, monitor });
  } finally {
    await closeDatabase(instance);
    await closeDatabase(monitor);
    await t.drop();
  }
}

describe("la carrera en el hueco entre el nombre y el tipo de una tabla", () => {
  // What broke the previous brake: the instance's catalog cache is emptied when other sessions of
  // the same Postgres commit many catalog changes while it does not read the notices (here, while
  // it waits for a lock). With the cache empty it has to read `pg_type` before reaching the gap;
  // the current brake lets it read.
  it(
    "con la caché del catálogo de la instancia vacía, la creación llega al hueco y choca con 42710",
    async () => {
      const other = await createTestDatabase({ migrate: false });
      try {
        await withInstance(async ({ t, instance, monitor }) => {
          const gate = (
            await t.db.$client.query<{ oid: number }>("select 'gate'::regclass::oid as oid")
          ).rows[0]?.oid;
          const session = await t.db.$client.connect();
          const conn = await instance.$client.connect();
          try {
            if (gate === undefined) throw new Error("the gate table is missing");
            const pid = (await conn.query<{ pid: number }>("select pg_backend_pid() as pid"))
              .rows[0]?.pid;
            if (pid === undefined) throw new Error("the instance has no server process");
            // The instance knows the `circle` type: it is in its cache.
            await conn.query("select null::circle");

            // While the instance waits for a lock it does not read the catalog change notices.
            // Another database commits many, more than fit in the server's queue, and on releasing
            // the lock the instance finds it fell behind and empties its cache. With temporary
            // tables and without waiting for the disk on committing: the notices are the same and
            // it does not load the disk of the other tests.
            await session.query("begin");
            await session.query("lock table gate in access exclusive mode");
            const reading = conn.query("select count(*) from gate");
            await vi.waitFor(
              async () => expect(await waitsOn(monitor, pid, gate)).toBe(true),
              WAIT,
            );
            await other.db.$client.query(
              `do $$ begin
                 perform set_config('synchronous_commit', 'off', false);
                 for i in 1..400 loop
                   create temp table churn (a int, b text); drop table churn; commit;
                 end loop;
               end $$`,
            );
            await session.query("commit");
            await reading;

            // It no longer knows `circle`: with `pg_type` taken whole, naming it makes it wait.
            await session.query("begin");
            await session.query("lock table pg_catalog.pg_type in access exclusive mode");
            let answered = false;
            const naming = conn.query("select null::circle").then(() => {
              answered = true;
            });
            const cold = await vi.waitFor(async () => {
              if (await waitsOn(monitor, pid, 1247)) return true;
              if (answered) return false;
              throw new Error("the instance neither waits for pg_type nor answered");
            }, WAIT);
            await session.query("rollback");
            await naming;
            expect(cold).toBe(true);
          } finally {
            await session.query("rollback").catch(() => {});
            session.release();
            conn.release();
          }

          const race = await raceInTheGap({
            db: t.db,
            monitor,
            instance,
            theirs: (creator) => creator.query("create table s.t (name text primary key)"),
            run: () => instance.$client.query(CREATE),
          });
          expect(race.outcome).toMatchObject({
            status: "rejected",
            reason: { code: "42710", message: 'type "t" already exists' },
          });
        });
      } finally {
        await other.drop();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "si la instancia espera otra cosa antes del hueco, la falla dice qué esperaba cada proceso",
    async () => {
      await withInstance(async ({ t, instance, monitor }) => {
        const holder = await t.db.$client.connect();
        try {
          await holder.query("begin");
          await holder.query("lock table gate in access exclusive mode");
          await expect(
            raceInTheGap({
              db: t.db,
              monitor,
              instance,
              theirs: (creator) => creator.query("create table s.t (name text primary key)"),
              run: () => instance.$client.query("select count(*) from gate"),
              reachTimeoutMs: SHORT_REACH_MS,
            }),
          ).rejects.toThrow(
            /Timed out waiting for the instance[\s\S]*WAITS FOR AccessShareLock on relation \d+/,
          );
        } finally {
          await holder.query("rollback");
          holder.release();
        }
      });
    },
    TIMEOUT_MS,
  );

  // What happened with the journal one: on failing the brake and the other creation were released,
  // the instance went on with what it had pending, and closing its pool waited for it to finish.
  // With the machine loaded that passed the test deadline and vitest kept its «Test timed out»,
  // without the failure text. Here the instance has something pending after the lock that stops it:
  // if it is not cut, on releasing it it creates `s.despues`.
  it(
    "si la instancia no llega al freno, la falla la corta y lo que tenía pendiente no sigue",
    async () => {
      await withInstance(async ({ t, instance, monitor }) => {
        const holder = await t.db.$client.connect();
        try {
          await holder.query("begin");
          await holder.query("lock table gate in access exclusive mode");
          await expect(
            raceInTheGap({
              db: t.db,
              monitor,
              instance,
              theirs: (creator) => creator.query("create table s.t (name text primary key)"),
              run: async () => {
                await instance.$client.query("select count(*) from gate");
                await instance.$client.query("create table s.despues (n int)");
              },
              reachTimeoutMs: SHORT_REACH_MS,
            }),
          ).rejects.toThrow(
            /Timed out waiting for the instance[\s\S]*\(the instance\) active Lock\/relation «select count\(\*\) from gate»: WAITS FOR AccessShareLock/,
          );
          // With the lock still taken, no database process waits for it any more.
          const waiting = await monitor.$client.query<{ n: number }>(
            `select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
              where a.datname = $1 and not l.granted`,
            [new URL(t.url).pathname.slice(1)],
          );
          expect(waiting.rows[0]?.n).toBe(0);
        } finally {
          await holder.query("rollback");
          holder.release();
        }
        // The lock released, what the instance had pending did not run. The pool has a single
        // connection: this statement waits for the instance to release it, that is, for `run` to
        // finish.
        await instance.$client.query("select 1");
        const after = await t.db.$client.query<{ found: boolean }>(
          "select to_regclass('s.despues') is not null as found",
        );
        expect(after.rows[0]?.found).toBe(false);
      });
    },
    TIMEOUT_MS,
  );

  it(
    "si la instancia termina sin escribir pg_type, la falla dice que no llegó al hueco",
    async () => {
      await withInstance(async ({ t, instance, monitor }) => {
        await expect(
          raceInTheGap({
            db: t.db,
            monitor,
            instance,
            theirs: (creator) => creator.query("create table s.t (name text primary key)"),
            run: () => instance.$client.query("select 1"),
          }),
        ).rejects.toThrow(
          "The instance did not reach the gap: it finished without waiting to write pg_type",
        );
      });
    },
    TIMEOUT_MS,
  );

  it(
    "si la instancia llega al freno y no choca, la falla lo dice y no la da por buena",
    async () => {
      await withInstance(async ({ t, instance, monitor }) => {
        await expect(
          raceInTheGap({
            db: t.db,
            monitor,
            instance,
            // The other creates another table: on committing it there is nothing to collide with.
            theirs: (creator) => creator.query("create table s.otra (name text primary key)"),
            run: () => instance.$client.query(CREATE),
          }),
        ).rejects.toThrow(
          /reached the brake but did not collide in the gap \(no 42710\)[\s\S]*the instance\) active Lock\/relation .*WAITS FOR RowExclusiveLock on pg_type/,
        );
      });
    },
    TIMEOUT_MS,
  );
});

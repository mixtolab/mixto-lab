/**
 * `raceInTheGap` (ADR 0188): lleva la creación al hueco aunque la caché del catálogo de la
 * instancia esté vacía, y cuando no llega, o llega y no choca, lo dice con lo que mostraba la base.
 *
 * Los datos son inventados.
 */
import { describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { createTestDatabase, raceInTheGap, testDatabaseAdminUrl } from "./test-database";

const TIMEOUT_MS = 60_000;
const WAIT = { timeout: 25_000, interval: 50 };
/** Lo que espera a que una instancia que no llega al freno se dé por vencida, en las de la falla. */
const SHORT_REACH_MS = 2_000;
const CREATE = "create table if not exists s.t (name text primary key)";

/** Cierto si el proceso `pid` espera un candado sobre `relation` (un número de `pg_class`). */
async function waitsOn(monitor: Database, pid: number, relation: number): Promise<boolean> {
  const result = await monitor.$client.query<{ found: boolean }>(
    `select exists (select 1 from pg_locks where pid = $1 and relation = $2 and not granted) as found`,
    [pid, relation],
  );
  return result.rows[0]?.found === true;
}

/**
 * Prepara una base con el esquema `s` y una tabla `gate`, la instancia (un pool de una conexión) y
 * una conexión que mira desde otra base. Lo cierra todo al terminar.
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
  // Lo que rompía el freno de antes: la caché del catálogo de la instancia se vacía cuando
  // otras sesiones del mismo Postgres confirman muchos cambios de catálogo mientras ella no lee los
  // avisos (aquí, mientras espera un candado). Con la caché vacía tiene que leer `pg_type` antes de
  // llegar al hueco; el freno de ahora la deja leer.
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
            // La instancia conoce el tipo `circle`: está en su caché.
            await conn.query("select null::circle");

            // Mientras la instancia espera un candado no lee los avisos de cambios del catálogo.
            // Otra base confirma muchos, más de los que caben en la cola del servidor, y al soltar
            // el candado la instancia encuentra que se quedó atrás y vacía su caché. Con tablas
            // temporales y sin esperar al disco al confirmar: los avisos son los mismos y no carga
            // el disco de las demás pruebas.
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

            // Ya no conoce `circle`: con `pg_type` tomado entero, nombrarlo la hace esperar.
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

  // Lo que pasaba con la del diario: al fallar se soltaban el freno y la otra
  // creación, la instancia seguía con lo que tenía pendiente, y cerrar su pool esperaba a que
  // terminara. Con la máquina cargada eso pasaba el plazo de la prueba y vitest se quedaba con su
  // «Test timed out», sin el texto de la falla. Aquí la instancia tiene algo pendiente después del
  // candado que la detiene: si no la cortan, al soltarlo crea `s.despues`.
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
          // Con el candado todavía tomado, ningún proceso de la base lo espera ya.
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
        // Soltado el candado, lo pendiente de la instancia no corrió. El pool tiene una sola conexión:
        // esta sentencia espera a que la instancia la suelte, es decir, a que termine `run`.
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
            // La otra crea otra tabla: al confirmarla no hay nada con que chocar.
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

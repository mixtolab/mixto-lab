/**
 * How migrations are ordered (ADR 0054): one at a time even if several instances start at once on
 * an empty database, with nothing half done if whoever has the turn dies, and with the same journal
 * drizzle leaves. That a role without permissions cannot take the turn is tested with the real
 * store, in `@mixto/platform` (`materialization/migration-order.test.ts`).
 *
 * Each test creates and migrates its own databases inside the body, so it carries its own deadline
 * (ADR 0042).
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as drizzleMigrate } from "drizzle-orm/node-postgres/migrator";
import { describe, expect, it } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { expectedMigrations, MigrationJournalError } from "./migrate-journal";
import {
  createTestDatabase,
  migrationsFolderWith,
  raceInTheGap,
  type TestDatabase,
  testDatabaseAdminUrl,
} from "./test-database";
import { startStallingProxy } from "./test-proxy";

const DB_TIMEOUT_MS = 30_000;
/** The real migrations, as drizzle reads them. */
const MIGRATIONS = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
/** Each migration of the folder with its name: to edit one in a test's copy. */
const EXPECTED = expectedMigrations(MIGRATIONS_DIR, MIGRATIONS);
/** A pending migration that leaves a table: if the table exists, it was applied. */
const PENDING_TABLE = "mixto_prueba_pendiente";
const pendingFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_pendiente",
      sql: `CREATE TABLE "${PENDING_TABLE}" (n integer);\n--> statement-breakpoint\nINSERT INTO "${PENDING_TABLE}" VALUES (1);`,
    },
  ]);
/** A migration that leaves something done and then keeps running: to cut it halfway. */
const halfDoneFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_a_medias",
      sql: 'CREATE TABLE "mixto_prueba_a_medias" (id integer);\n--> statement-breakpoint\nSELECT pg_sleep(600);',
    },
  ]);

/**
 * As the previous version migrated (the `runMigrations` that was on main): a loose lock of fixed
 * number and drizzle's `migrate`, which reads the journal before opening its transaction.
 */
async function migrateAsBefore90(db: Database, migrationsFolder: string): Promise<void> {
  const client = await db.$client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [7_216_530_914]);
    try {
      await drizzleMigrate(drizzle(client), { migrationsFolder });
    } finally {
      await client.query("select pg_advisory_unlock($1)", [7_216_530_914]);
    }
  } finally {
    client.release();
  }
}

/** The gate of the two-versions test: the test takes it and releases it. */
const GATE = 4_190_000_001;
/**
 * A migration that only changes data (nothing in it clashes with an equal one) and then stays at
 * the gate: that way both versions have already applied it, uncommitted, when the test releases
 * them.
 */
const dataOnlyFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_solo_datos",
      sql: `INSERT INTO "mixto_prueba_una_vez" VALUES (1);\n--> statement-breakpoint\nSELECT pg_advisory_xact_lock_shared(${GATE});`,
    },
  ]);

/** The unique and valid indexes the journal has on the date alone. */
async function onceIndexes(db: Database): Promise<number> {
  const result = await db.$client.query<{ n: number }>(
    `select count(*)::int as n
     from pg_index i
     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
     where i.indrelid = 'drizzle.__drizzle_migrations'::regclass
       and i.indisunique and i.indisvalid and i.indpred is null
       and i.indnkeyatts = 1 and a.attname = 'created_at'`,
  );
  return result.rows[0]?.n ?? 0;
}

async function journalOf(db: Database): Promise<{ hash: string; created_at: string }[]> {
  const result = await db.$client.query<{ hash: string; created_at: string }>(
    "select hash, created_at::text as created_at from drizzle.__drizzle_migrations order by id",
  );
  return result.rows;
}

/** Each migration of the folder was noted once, in order, and no more. */
async function expectAppliedOnce(db: Database): Promise<void> {
  expect(await journalOf(db)).toEqual(
    MIGRATIONS.map((migration) => ({
      hash: migration.hash,
      created_at: String(migration.folderMillis),
    })),
  );
}

async function tableExists(db: Database, name: string): Promise<boolean> {
  const result = await db.$client.query("select to_regclass($1) is not null as found", [name]);
  return result.rows[0]?.found === true;
}

/**
 * Waits for `probe` to return something; if it does not happen within the deadline, it fails saying
 * what it was waiting for. The deadline stays close to each test's (30 s), so that with the machine
 * loaded the test expires and not this wait.
 */
async function waitFor<T>(
  what: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = 25_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The server process running a statement like `pattern`, if there is one. */
async function runningPid(db: Database, pattern: string): Promise<number | undefined> {
  const result = await db.$client.query<{ pid: number }>(
    `select pid from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid() and state = 'active'
       and query like $1`,
    [pattern],
  );
  return result.rows[0]?.pid;
}

/** How many server processes wait for a lock in a statement like `pattern`. */
async function waitingOn(db: Database, pattern: string): Promise<number> {
  const result = await db.$client.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity
     where datname = current_database() and wait_event_type = 'Lock' and query like $1`,
    [pattern],
  );
  return result.rows[0]?.n ?? 0;
}

/** For `waitFor`: something when there are already at least `wanted` waiting. */
async function atLeast(wanted: number, count: Promise<number>): Promise<true | undefined> {
  return (await count) >= wanted ? true : undefined;
}

/**
 * What there is in the journal schema: each relation with its class, the journal columns and its
 * indexes. To compare one database with another.
 */
async function journalShape(db: Database): Promise<string[]> {
  const result = await db.$client.query<{ line: string }>(
    `select c.relname || ' ' || c.relkind::text as line
       from pg_class c where c.relnamespace = 'drizzle'::regnamespace
     union all
     select a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text
            || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
       from pg_attribute a
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'drizzle.__drizzle_migrations'::regclass and a.attnum > 0
        and not a.attisdropped
     union all
     select pg_get_indexdef(i.indexrelid)
       from pg_index i where i.indrelid = 'drizzle.__drizzle_migrations'::regclass
     order by 1`,
  );
  return result.rows.map((row) => row.line);
}

async function withEmptyDatabase(work: (t: TestDatabase) => Promise<void>): Promise<void> {
  const t = await createTestDatabase({ migrate: false });
  try {
    await work(t);
  } finally {
    await t.drop();
  }
}

describe("el turno de las migraciones", () => {
  // A process that is stopped, not dead, keeps its connection open and answers nothing: the database
  // does not take it for gone. What ends its turn is the idle deadline of the session (issue #12).
  it(
    "a process stopped with the turn loses it, and the one waiting migrates",
    async () => {
      const pending = migrationsFolderWith([
        {
          tag: "9000_held",
          sql: `CREATE TABLE "mixto_prueba_parada" (n integer);\n--> statement-breakpoint\nSELECT pg_advisory_xact_lock_shared(${GATE});`,
        },
      ]);
      const t = await createTestDatabase();
      const proxy = await startStallingProxy(t.url, { keepServerOpen: true });
      const stopped = createDatabase(proxy.url, { poolMax: 1, idleInTransactionTimeoutMs: 1_000 });
      const waiting = createDatabase(t.url, { poolMax: 1 });
      const gate = await t.db.$client.connect();
      try {
        await gate.query("select pg_advisory_lock($1)", [GATE]);
        const first = runMigrations(stopped, pending.folder);
        first.catch(() => {});
        await waitFor("the first to stop at the gate with the turn", () =>
          atLeast(1, waitingOn(t.db, "%pg_advisory_xact_lock_shared%")),
        );
        proxy.stall();
        const second = runMigrations(waiting, pending.folder);
        second.catch(() => {});
        await waitFor("the second to wait for its turn", () =>
          atLeast(1, waitingOn(t.db, "lock table%")),
        );
        await gate.query("select pg_advisory_unlock($1)", [GATE]);
        await second;
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
        expect(await tableExists(t.db, "mixto_prueba_parada")).toBe(true);
        proxy.cut();
        await expect(first).rejects.toThrow();
      } finally {
        await gate.query("select pg_advisory_unlock_all()").catch(() => {});
        gate.release();
        await proxy.close();
        await closeDatabase(stopped);
        await closeDatabase(waiting);
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // The three ways of starting at once on an empty database. In the last two, a third connection
  // creates what the turn needs and does not commit: both instances stay waiting in their own
  // creation and, on committing, both find that another already created it.
  it.each([
    { case: "sin nada en medio", hold: [] },
    {
      case: "con el esquema del diario a medio crear",
      hold: [
        'CREATE SCHEMA "drizzle"',
        'CREATE TABLE "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
      ],
      waitsOn: "CREATE SCHEMA%",
    },
    {
      case: "con el diario a medio crear",
      before: ['CREATE SCHEMA "drizzle"'],
      hold: [
        'CREATE TABLE "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
      ],
      waitsOn: "CREATE TABLE%",
    },
  ])(
    "dos instancias que parten a la vez sobre una base vacía terminan bien y migran una sola vez ($case)",
    async ({ hold, before, waitsOn }) => {
      await withEmptyDatabase(async (t) => {
        const first = createDatabase(t.url, { poolMax: 1 });
        const second = createDatabase(t.url, { poolMax: 1 });
        const creator = await t.db.$client.connect();
        try {
          for (const statement of before ?? []) await creator.query(statement);
          await creator.query("begin");
          for (const statement of hold) await creator.query(statement);
          const both = Promise.all([runMigrations(first), runMigrations(second)]);
          both.catch(() => {});
          if (waitsOn) {
            await waitFor("both instances to wait on the creation", () =>
              atLeast(2, waitingOn(t.db, waitsOn)),
            );
          }
          await creator.query("commit");
          await both;
        } finally {
          await creator.query("rollback").catch(() => {});
          creator.release();
          await closeDatabase(first);
          await closeDatabase(second);
        }
        await expectAppliedOnce(t.db);
      });
    },
    DB_TIMEOUT_MS,
  );

  // The race of ADR 0180. Creating the journal looks first whether the table name is taken and then
  // whether that of its row type is. If the other creation commits right in between, the database
  // answers «type already exists» (42710). With the machine free that gap lasts very little;
  // `raceInTheGap` opens it with a brake that does not depend on the instance's catalog cache (ADR
  // 0188) and fails if the instance did not collide there.
  it(
    "una instancia que crea el diario mientras otra lo confirma entre medio termina bien y deja lo mismo que si migrara sola",
    async () => {
      const alone = await createTestDatabase();
      const aloneShape = await journalShape(alone.db);
      await alone.drop();
      await withEmptyDatabase(async (t) => {
        const instance = createDatabase(t.url, { poolMax: 1 });
        const monitor = createDatabase(testDatabaseAdminUrl(), { poolMax: 1 });
        try {
          await t.db.$client.query('CREATE SCHEMA "drizzle"');
          const race = await raceInTheGap({
            db: t.db,
            monitor,
            instance,
            theirs: (creator) =>
              creator.query(
                'CREATE TABLE "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
              ),
            run: () => runMigrations(instance),
          });
          // It collided in the gap (`raceInTheGap` checks it) and went on with what was left.
          expect(race.failures.map((failure) => failure.message)).toContain(
            'type "__drizzle_migrations" already exists',
          );
          expect(race.outcome).toEqual({ status: "fulfilled", value: undefined });
        } finally {
          await closeDatabase(instance);
          await closeDatabase(monitor);
        }
        await expectAppliedOnce(t.db);
        expect(await journalShape(t.db)).toEqual(aloneShape);
      });
    },
    2 * DB_TIMEOUT_MS,
  );

  // Deciding by what was left does not cover up a real failure: if creating fails and the journal
  // is still not there, the failure arrives as is. It fixes a behavior that was already there (ADR
  // 0180).
  it(
    "si crear el diario falla y el diario no está, la falla llega y no se aplica nada",
    async () => {
      await withEmptyDatabase(async (t) => {
        await t.db.$client.query('CREATE SCHEMA "drizzle"');
        await t.db.$client.query(`CREATE TYPE "drizzle"."__drizzle_migrations" AS ENUM ('otra')`);
        await expect(runMigrations(t.db)).rejects.toMatchObject({ code: "42710" });
        expect(await tableExists(t.db, "drizzle.__drizzle_migrations")).toBe(false);
        expect(await tableExists(t.db, "workspace")).toBe(false);
      });
    },
    DB_TIMEOUT_MS,
  );

  it(
    "si se corta la conexión que tiene el turno a mitad de camino, nada queda a medias y otra instancia migra",
    async () => {
      const slow = halfDoneFolder();
      await withEmptyDatabase(async (t) => {
        const first = createDatabase(t.url, { poolMax: 1 });
        const second = createDatabase(t.url, { poolMax: 1 });
        try {
          // The first applies all the migrations and stays on the last one, with the turn.
          const cut = runMigrations(first, slow.folder);
          cut.catch(() => {});
          const pid = await waitFor("the first instance to reach the slow migration", () =>
            runningPid(t.db, "%pg_sleep(600)%"),
          );
          // The second waits its turn.
          const after = runMigrations(second);
          after.catch(() => {});
          await waitFor("the second instance to wait for its turn", () =>
            atLeast(1, waitingOn(t.db, "lock table%")),
          );
          await t.db.$client.query("select pg_terminate_backend($1)", [pid]);
          await expect(cut).rejects.toThrow();
          await after;
        } finally {
          await closeDatabase(first);
          await closeDatabase(second);
          slow.remove();
        }
        // Nothing of what the first did was left: the second applied everything, once.
        expect(await tableExists(t.db, "mixto_prueba_a_medias")).toBe(false);
        await expectAppliedOnce(t.db);
      });
    },
    DB_TIMEOUT_MS,
  );

  // It starts a separate Node process and waits for the database to check the connection (every 5
  // s): it passes the 30 s of the others with the machine loaded. Without the check, the statement
  // in progress would go on ten minutes with the turn taken and the test would expire.
  it("si el proceso que migra muere, la base suelta su turno sin esperar a que termine la sentencia en curso", async () => {
    const slow = halfDoneFolder();
    await withEmptyDatabase(async (t) => {
      const second = createDatabase(t.url, { poolMax: 1 });
      const here = dirname(fileURLToPath(import.meta.url));
      const script = [
        `import { createDatabase } from ${JSON.stringify(pathToFileURL(join(here, "client.ts")).href)};`,
        `import { runMigrations } from ${JSON.stringify(pathToFileURL(join(here, "migrate.ts")).href)};`,
        "const db = createDatabase(process.env.MIXTO_TEST_MIGRATE_URL, { poolMax: 1 });",
        "await runMigrations(db, process.env.MIXTO_TEST_MIGRATE_FOLDER);",
      ].join("\n");
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", script],
        {
          cwd: here,
          env: {
            ...process.env,
            MIXTO_TEST_MIGRATE_URL: t.url,
            MIXTO_TEST_MIGRATE_FOLDER: slow.folder,
          },
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      try {
        const pid = await waitFor(
          "the child process to reach the slow migration",
          () => runningPid(t.db, "%pg_sleep(600)%"),
          45_000,
        ).catch((error: unknown) => {
          // If the child process did not arrive, what it wrote says why.
          throw new Error(`${String(error)}; child stderr: ${stderr}`);
        });
        const after = runMigrations(second);
        after.catch(() => {});
        await waitFor("the second instance to wait for its turn", () =>
          atLeast(1, waitingOn(t.db, "lock table%")),
        );
        child.kill("SIGKILL");
        await exited;
        await after;
        // The server process of the one that died is no longer there.
        expect(
          (await t.db.$client.query("select 1 from pg_stat_activity where pid = $1", [pid]))
            .rowCount,
        ).toBe(0);
      } finally {
        child.kill("SIGKILL");
        await closeDatabase(second);
        slow.remove();
      }
      expect(await tableExists(t.db, "mixto_prueba_a_medias")).toBe(false);
      await expectAppliedOnce(t.db);
    });
  }, 60_000);

  // With short deadlines set on the database, the second instance waits its turn longer than those
  // deadlines and finishes; and the migration runs with the database deadlines, not with the wait
  // ones.
  it(
    "la espera por el turno no tiene plazo, y las migraciones corren con los plazos de la base",
    async () => {
      const holding = migrationsFolderWith([
        {
          tag: "9000_con_plazos",
          sql: [
            `CREATE TABLE "mixto_prueba_plazos" AS SELECT current_setting('lock_timeout') AS lock_timeout, current_setting('statement_timeout') AS statement_timeout;`,
            // It has the turn for some five seconds, with statements that fit within the database
            // deadline.
            ...Array.from({ length: 10 }, () => "SELECT pg_sleep(0.5);"),
          ].join("\n--> statement-breakpoint\n"),
        },
      ]);
      const t = await createTestDatabase();
      const name = new URL(t.url).pathname.slice(1);
      await t.db.$client.query(`alter database "${name}" set lock_timeout = '100ms'`);
      await t.db.$client.query(`alter database "${name}" set statement_timeout = '2s'`);
      const first = createDatabase(t.url, { poolMax: 1 });
      const second = createDatabase(t.url, { poolMax: 1 });
      try {
        const holder = runMigrations(first, holding.folder);
        holder.catch(() => {});
        await waitFor("the first instance to hold the turn", () =>
          runningPid(t.db, "%pg_sleep(0.5)%"),
        );
        const waiter = runMigrations(second, holding.folder);
        waiter.catch(() => {});
        await waitFor("the second instance to wait for its turn", () =>
          atLeast(1, waitingOn(t.db, "lock table%")),
        );
        await holder;
        await waiter;
        const recorded = await t.db.$client.query(
          "select lock_timeout, statement_timeout from mixto_prueba_plazos",
        );
        expect(recorded.rows).toEqual([{ lock_timeout: "100ms", statement_timeout: "2s" }]);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        await closeDatabase(first);
        await closeDatabase(second);
        holding.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // The turn orders those who take it. The previous version does not take it, and the new one does
  // not take that one's number: on a database behind both, both find the same migration pending.
  // What prevents it from being applied twice is the journal, which does not admit the same one
  // twice (ADR 0054, "Changes from the review").
  it.each([
    { order: "la nueva primero", newFirst: true },
    { order: "la vieja primero", newFirst: false },
  ])(
    "si a la vez migra la versión anterior al #90, una migración que solo cambia datos queda aplicada una vez ($order)",
    async ({ newFirst }) => {
      const pending = dataOnlyFolder();
      await withEmptyDatabase(async (t) => {
        // A database the old version migrated: its journal is drizzle's, with nothing more.
        await migrateAsBefore90(t.db, MIGRATIONS_DIR);
        expect(await onceIndexes(t.db)).toBe(0);
        await t.db.$client.query('CREATE TABLE "mixto_prueba_una_vez" (n integer)');
        const newer = createDatabase(t.url, { poolMax: 1 });
        const older = createDatabase(t.url, { poolMax: 1 });
        const gate = await t.db.$client.connect();
        try {
          await gate.query("select pg_advisory_lock($1)", [GATE]);
          const parked = (wanted: number) =>
            waitFor(`${wanted} version(s) to apply the migration and stop at the gate`, () =>
              atLeast(wanted, waitingOn(t.db, "%pg_advisory_xact_lock_shared%")),
            );
          const start = (isNew: boolean) => {
            const run = isNew
              ? runMigrations(newer, pending.folder)
              : migrateAsBefore90(older, pending.folder);
            run.catch(() => {});
            return run;
          };
          const first = start(newFirst);
          await parked(1);
          const second = start(!newFirst);
          await parked(2);
          // Both already applied the migration, each in its transaction. Now they go on.
          await gate.query("select pg_advisory_unlock($1)", [GATE]);
          const [ofNew, ofOld] = newFirst ? [first, second] : [second, first];
          await ofNew;
          // The old one gets to note what the new one already noted: the database rejects it and
          // undoes what it did.
          await expect(ofOld).rejects.toMatchObject({ cause: { code: "23505" } });
        } finally {
          await gate.query("select pg_advisory_unlock_all()").catch(() => {});
          gate.release();
          await closeDatabase(newer);
          await closeDatabase(older);
          pending.remove();
        }
        const applied = await t.db.$client.query('select n from "mixto_prueba_una_vez"');
        expect(applied.rows).toEqual([{ n: 1 }]);
        const journal = await journalOf(t.db);
        expect(journal.length).toBe(MIGRATIONS.length + 1);
        expect(new Set(journal.map((row) => row.created_at)).size).toBe(journal.length);
      });
    },
    DB_TIMEOUT_MS,
  );

  it(
    "el diario no admite la misma migración dos veces, y con una ya repetida no se aplica nada",
    async () => {
      const extra = migrationsFolderWith([
        { tag: "9000_una_mas", sql: 'CREATE TABLE "mixto_prueba_una_mas" (id integer);' },
      ]);
      const ours = await createTestDatabase();
      const repeated = await createTestDatabase({ migrate: false });
      try {
        // Running it again does not add another index.
        await runMigrations(ours.db);
        expect(await onceIndexes(ours.db)).toBe(1);
        await expect(
          ours.db.$client.query(
            `insert into drizzle.__drizzle_migrations (hash, created_at)
             select hash, created_at from drizzle.__drizzle_migrations order by id limit 1`,
          ),
        ).rejects.toMatchObject({ code: "23505" });

        // A journal that already brings a migration noted twice: one does not go on over it.
        await migrateAsBefore90(repeated.db, MIGRATIONS_DIR);
        await repeated.db.$client.query(
          `insert into drizzle.__drizzle_migrations (hash, created_at)
           select hash, created_at from drizzle.__drizzle_migrations order by id desc limit 1`,
        );
        const twice = (await journalOf(repeated.db)).at(-1)?.created_at;
        await expect(runMigrations(repeated.db, extra.folder)).rejects.toMatchObject({
          name: "MigrationJournalError",
          problems: [{ kind: "repeated", tag: EXPECTED.at(-1)?.tag, createdAt: twice, times: 2 }],
        });
        expect(await tableExists(repeated.db, "mixto_prueba_una_mas")).toBe(false);
        expect((await journalOf(repeated.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        extra.remove();
        await ours.drop();
        await repeated.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "deja el mismo diario que drizzle y sigue una base que drizzle migró, y al revés",
    async () => {
      const extra = migrationsFolderWith([
        { tag: "9000_una_mas", sql: 'CREATE TABLE "mixto_prueba_una_mas" (id integer);' },
      ]);
      const byDrizzle = await createTestDatabase({ migrate: false });
      const ours = await createTestDatabase({ migrate: false });
      try {
        await drizzleMigrate(drizzle(byDrizzle.db.$client), { migrationsFolder: MIGRATIONS_DIR });
        await runMigrations(ours.db);
        await expectAppliedOnce(byDrizzle.db);
        await expectAppliedOnce(ours.db);

        // Over what the other left, each one applies only the missing one.
        await runMigrations(byDrizzle.db, extra.folder);
        await drizzleMigrate(drizzle(ours.db.$client), { migrationsFolder: extra.folder });
        const expected = readMigrationFiles({ migrationsFolder: extra.folder }).map(
          (migration) => ({ hash: migration.hash, created_at: String(migration.folderMillis) }),
        );
        expect(await journalOf(byDrizzle.db)).toEqual(expected);
        expect(await journalOf(ours.db)).toEqual(expected);
        expect(await tableExists(byDrizzle.db, "mixto_prueba_una_mas")).toBe(true);

        // Running it again does nothing.
        await runMigrations(byDrizzle.db, extra.folder);
        expect(await journalOf(byDrizzle.db)).toEqual(expected);
      } finally {
        extra.remove();
        await byDrizzle.drop();
        await ours.drop();
      }
    },
    DB_TIMEOUT_MS,
  );
});

/** What whoever operates sees when the database is not that of the files (ADR 0061). */
describe("las huellas de lo ya aplicado", () => {
  /** The last of the real migrations, and the first: the two ends of what was applied. */
  const FIRST = 0;
  const LAST = EXPECTED.length - 1;

  /** Edits in the copy of a folder the file of a migration, as whoever changes it would. */
  function edit(folder: string, index: number): string {
    const tag = EXPECTED[index]?.tag ?? "";
    appendFileSync(join(folder, `${tag}.sql`), "\n-- editada después de aplicarse\n");
    return tag;
  }

  /**
   * It failed without applying anything: the pending migration is not there and the journal is the
   * previous one.
   */
  async function expectUntouched(db: Database, before: { hash: string; created_at: string }[]) {
    expect(await tableExists(db, PENDING_TABLE)).toBe(false);
    expect(await journalOf(db)).toEqual(before);
  }

  it(
    "con los archivos sin cambios, pasa y aplica lo pendiente, y correrlo otra vez no hace nada",
    async () => {
      const pending = pendingFolder();
      const t = await createTestDatabase();
      try {
        await runMigrations(t.db, pending.folder);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
        const rows = await t.db.$client.query(`select n from "${PENDING_TABLE}"`);
        expect(rows.rows).toEqual([{ n: 1 }]);
        await runMigrations(t.db, pending.folder);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it.each([
    { which: "la primera", index: FIRST },
    { which: "la última", index: LAST },
  ])(
    "con $which migración aplicada y editada en la carpeta, falla sin aplicar nada y la nombra",
    async ({ index }) => {
      const pending = pendingFolder();
      const t = await createTestDatabase();
      try {
        const before = await journalOf(t.db);
        const tag = edit(pending.folder, index);
        const edited = readMigrationFiles({ migrationsFolder: pending.folder })[index];
        const error = await runMigrations(t.db, pending.folder).then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(MigrationJournalError);
        if (!(error instanceof MigrationJournalError)) return;
        expect(error.problems).toEqual([
          {
            kind: "edited",
            tag,
            createdAt: before[index]?.created_at,
            expectedHash: edited?.hash,
            foundHash: before[index]?.hash,
          },
        ]);
        // The error says which migration, what fingerprint it expected, which it found and what to
        // do.
        expect(error.message).toContain(tag);
        expect(error.message).toContain(edited?.hash);
        expect(error.message).toContain(before[index]?.hash);
        expect(error.message).toContain("ADR 0048");
        // Neither the database address nor its password, nor the migration's SQL.
        const url = new URL(t.url);
        expect(error.message).not.toContain(t.url);
        if (url.password !== "") expect(error.message).not.toContain(url.password);
        expect(error.message).not.toContain("CREATE TABLE");
        await expectUntouched(t.db, before);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "una base que migró drizzle (la versión de antes) pasa: su huella es la misma",
    async () => {
      const pending = pendingFolder();
      const t = await createTestDatabase({ migrate: false });
      try {
        await migrateAsBefore90(t.db, MIGRATIONS_DIR);
        await runMigrations(t.db, pending.folder);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // Going back to an earlier version of the app after migrating: the database brings what the files
  // do not have. It fails and applies nothing, whether or not the old version has something pending
  // (ADR 0061): in the first case it has nothing, in the other two it does.
  it.each([
    {
      case: "la base está más adelante que los archivos (se volvió a una versión anterior)",
      prepare: async (t: TestDatabase) => {
        const newer = migrationsFolderWith([
          {
            tag: "9000_de_la_version_nueva",
            sql: 'CREATE TABLE "mixto_prueba_nueva" (id integer);',
          },
        ]);
        try {
          await runMigrations(t.db, newer.folder);
        } finally {
          newer.remove();
        }
        return MIGRATIONS_DIR;
      },
      table: "mixto_prueba_nueva",
    },
    {
      case: "la fila anotada no tiene fecha",
      prepare: async (t: TestDatabase) => {
        await t.db.$client.query(
          "insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, null)",
          ["f".repeat(64)],
        );
        return undefined;
      },
      table: undefined,
    },
    {
      case: "la fila anotada es más vieja que todos los archivos",
      prepare: async (t: TestDatabase) => {
        await t.db.$client.query(
          "insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, 5)",
          ["f".repeat(64)],
        );
        return undefined;
      },
      table: undefined,
    },
  ])(
    "con una fila aplicada que no tiene archivo falla sin aplicar nada: $case",
    async ({ prepare, table }) => {
      const pending = pendingFolder();
      const t = await createTestDatabase();
      try {
        const folder = (await prepare(t)) ?? pending.folder;
        const before = await journalOf(t.db);
        const error = await runMigrations(t.db, folder).then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(MigrationJournalError);
        if (!(error instanceof MigrationJournalError)) return;
        expect(error.problems.map((problem) => problem.kind)).toEqual(["unknown"]);
        expect(error.message).toContain("restore the backup");
        expect(error.message).not.toContain(t.url);
        await expectUntouched(t.db, before);
        // What the new version had done stays as it was: nobody touched it.
        if (table !== undefined) expect(await tableExists(t.db, table)).toBe(true);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // Proposal (ADR 0061): a file with a date earlier than the last applied one that the database
  // never noted, drizzle would skip forever without warning.
  it(
    "con un archivo más viejo que la última aplicada y sin fila, falla sin aplicar nada y lo nombra",
    async () => {
      const pending = pendingFolder();
      const t = await createTestDatabase();
      try {
        const skipped = EXPECTED[1];
        await t.db.$client.query("delete from drizzle.__drizzle_migrations where created_at = $1", [
          skipped?.createdAt,
        ]);
        const before = await journalOf(t.db);
        const error = await runMigrations(t.db, pending.folder).then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(MigrationJournalError);
        if (!(error instanceof MigrationJournalError)) return;
        expect(error.problems).toEqual([
          {
            kind: "skipped",
            tag: skipped?.tag,
            createdAt: skipped?.createdAt,
            expectedHash: skipped?.hash,
          },
        ]);
        expect(error.message).toContain(skipped?.tag);
        await expectUntouched(t.db, before);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // The comparison goes inside the turn: if it did it before, the waiting instance would see the
  // journal from before the other noted, and would take as pending what the other already applied
  // with another SQL.
  it(
    "la instancia que espera el turno compara con lo que la otra dejó anotado, no con lo de antes",
    async () => {
      // Both bring a migration with the same date and different SQL: only one can be the applied
      // one. The first stays at the gate with the turn taken.
      const winner = migrationsFolderWith([
        {
          tag: "9000_extra",
          sql: `CREATE TABLE "mixto_prueba_ganadora" (id integer);\n--> statement-breakpoint\nSELECT pg_advisory_xact_lock_shared(${GATE});`,
        },
      ]);
      const loser = migrationsFolderWith([
        { tag: "9000_extra", sql: 'CREATE TABLE "mixto_prueba_perdedora" (id integer);' },
      ]);
      const t = await createTestDatabase();
      const first = createDatabase(t.url, { poolMax: 1 });
      const second = createDatabase(t.url, { poolMax: 1 });
      const gate = await t.db.$client.connect();
      try {
        await gate.query("select pg_advisory_lock($1)", [GATE]);
        const holder = runMigrations(first, winner.folder);
        holder.catch(() => {});
        await waitFor("the first instance to stop at the gate with the turn", () =>
          atLeast(1, waitingOn(t.db, "%pg_advisory_xact_lock_shared%")),
        );
        const waiter = runMigrations(second, loser.folder);
        waiter.catch(() => {});
        await waitFor("the second instance to wait for its turn", () =>
          atLeast(1, waitingOn(t.db, "lock table%")),
        );
        await gate.query("select pg_advisory_unlock($1)", [GATE]);
        await holder;
        const error = await waiter.then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(MigrationJournalError);
        if (!(error instanceof MigrationJournalError)) return;
        expect(error.problems.map((problem) => problem.kind)).toEqual(["edited"]);
        expect(error.message).toContain("9000_extra");
        expect(await tableExists(t.db, "mixto_prueba_ganadora")).toBe(true);
        expect(await tableExists(t.db, "mixto_prueba_perdedora")).toBe(false);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        await gate.query("select pg_advisory_unlock_all()").catch(() => {});
        gate.release();
        await closeDatabase(first);
        await closeDatabase(second);
        winner.remove();
        loser.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "dos instancias a la vez sobre una base ya migrada, con la comparación en marcha, aplican lo pendiente una sola vez",
    async () => {
      const pending = pendingFolder();
      const t = await createTestDatabase();
      const first = createDatabase(t.url, { poolMax: 1 });
      const second = createDatabase(t.url, { poolMax: 1 });
      try {
        await Promise.all([
          runMigrations(first, pending.folder),
          runMigrations(second, pending.folder),
        ]);
        const rows = await t.db.$client.query(`select n from "${PENDING_TABLE}"`);
        expect(rows.rows).toEqual([{ n: 1 }]);
        expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
      } finally {
        await closeDatabase(first);
        await closeDatabase(second);
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // The database may bring another default isolation level (whoever operates it sets it, per
  // database or per role). With `repeatable read` or `serializable`, a transaction looks at the
  // database as it was at its first statement: if the migrating one took that level, the instance
  // waiting for the turn would read the journal from before the other noted (ADR 0061, "Changes from the review").
  describe.each(["repeatable read", "serializable"])("con la base en %s por defecto", (level) => {
    /** A test database whose new connections start with that isolation level. */
    async function createDatabaseAt(): Promise<TestDatabase> {
      const t = await createTestDatabase();
      const name = new URL(t.url).pathname.slice(1);
      await t.db.$client.query(
        `alter database "${name}" set default_transaction_isolation = '${level}'`,
      );
      return t;
    }

    // Going back to the previous version while the new one is still migrating: the previous one
    // waits for the turn with nothing pending. It has to see what the new one noted and refuse, not
    // finish green.
    it(
      "la versión anterior que espera el turno ve lo que la nueva anotó y falla sin aplicar nada",
      async () => {
        const newer = migrationsFolderWith([
          {
            tag: "9000_de_la_version_nueva",
            sql: `CREATE TABLE "mixto_prueba_nueva" (id integer);\n--> statement-breakpoint\nSELECT pg_advisory_xact_lock_shared(${GATE});`,
          },
        ]);
        const t = await createDatabaseAt();
        const first = createDatabase(t.url, { poolMax: 1 });
        const second = createDatabase(t.url, { poolMax: 1 });
        const gate = await t.db.$client.connect();
        try {
          // The app's pool asks for `read committed` (issue #12). The turn does not lean on that: this
          // connection, the only one of its pool, is left with the database's level.
          await second.$client.query(`set default_transaction_isolation = '${level}'`);
          const isolation = await second.$client.query("show transaction_isolation");
          expect(isolation.rows).toEqual([{ transaction_isolation: level }]);
          await gate.query("select pg_advisory_lock($1)", [GATE]);
          const holder = runMigrations(first, newer.folder);
          holder.catch(() => {});
          await waitFor("the newer version to stop at the gate with the turn", () =>
            atLeast(1, waitingOn(t.db, "%pg_advisory_xact_lock_shared%")),
          );
          const waiter = runMigrations(second, MIGRATIONS_DIR);
          waiter.catch(() => {});
          await waitFor("the older version to wait for its turn", () =>
            atLeast(1, waitingOn(t.db, "lock table%")),
          );
          await gate.query("select pg_advisory_unlock($1)", [GATE]);
          await holder;
          const error = await waiter.then(
            () => undefined,
            (thrown: unknown) => thrown,
          );
          expect(error).toBeInstanceOf(MigrationJournalError);
          if (!(error instanceof MigrationJournalError)) return;
          expect(error.problems.map((problem) => problem.kind)).toEqual(["unknown"]);
          expect(await tableExists(t.db, "mixto_prueba_nueva")).toBe(true);
          expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
        } finally {
          await gate.query("select pg_advisory_unlock_all()").catch(() => {});
          gate.release();
          await closeDatabase(first);
          await closeDatabase(second);
          newer.remove();
          await t.drop();
        }
      },
      DB_TIMEOUT_MS,
    );

    it(
      "dos instancias a la vez aplican lo pendiente una sola vez, y ninguna falla",
      async () => {
        const pending = pendingFolder();
        const t = await createDatabaseAt();
        const first = createDatabase(t.url, { poolMax: 1 });
        const second = createDatabase(t.url, { poolMax: 1 });
        try {
          await Promise.all([
            runMigrations(first, pending.folder),
            runMigrations(second, pending.folder),
          ]);
          const rows = await t.db.$client.query(`select n from "${PENDING_TABLE}"`);
          expect(rows.rows).toEqual([{ n: 1 }]);
          expect((await journalOf(t.db)).length).toBe(MIGRATIONS.length + 1);
        } finally {
          await closeDatabase(first);
          await closeDatabase(second);
          pending.remove();
          await t.drop();
        }
      },
      DB_TIMEOUT_MS,
    );
  });
});

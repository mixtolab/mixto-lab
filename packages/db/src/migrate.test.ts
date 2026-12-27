/**
 * Cómo se ordenan las migraciones (ADR 0054): de a una aunque varias instancias partan a la vez
 * sobre una base vacía, sin nada a medias si quien tiene el turno muere, y con el mismo diario que
 * deja drizzle. Que un rol sin permisos no pueda tomar el turno se prueba con el almacén de
 * verdad, en `@mixto/platform` (`materialization/migration-order.test.ts`).
 *
 * Cada prueba crea y migra sus propias bases dentro del cuerpo, así que lleva su propio plazo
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

const DB_TIMEOUT_MS = 30_000;
/** Las migraciones de verdad, como las lee drizzle. */
const MIGRATIONS = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR });
/** Cada migración de la carpeta con su nombre: para editar una en la copia de una prueba. */
const EXPECTED = expectedMigrations(MIGRATIONS_DIR, MIGRATIONS);
/** Una migración pendiente que deja una tabla: si la tabla existe, se aplicó. */
const PENDING_TABLE = "mixto_prueba_pendiente";
const pendingFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_pendiente",
      sql: `CREATE TABLE "${PENDING_TABLE}" (n integer);\n--> statement-breakpoint\nINSERT INTO "${PENDING_TABLE}" VALUES (1);`,
    },
  ]);
/** Una migración que deja algo hecho y después se queda corriendo: para cortarla a mitad. */
const halfDoneFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_a_medias",
      sql: 'CREATE TABLE "mixto_prueba_a_medias" (id integer);\n--> statement-breakpoint\nSELECT pg_sleep(600);',
    },
  ]);

/**
 * Como migraba la versión anterior (el `runMigrations` que estaba en main): un candado
 * suelto de número fijo y el `migrate` de drizzle, que lee el diario antes de abrir su transacción.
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

/** La compuerta de la prueba de las dos versiones: la prueba la toma y la suelta. */
const GATE = 4_190_000_001;
/**
 * Una migración que solo cambia datos (nada en ella choca con otra igual) y después se queda en
 * la compuerta: así las dos versiones ya la aplicaron, sin confirmar, cuando la prueba las suelta.
 */
const dataOnlyFolder = () =>
  migrationsFolderWith([
    {
      tag: "9000_solo_datos",
      sql: `INSERT INTO "mixto_prueba_una_vez" VALUES (1);\n--> statement-breakpoint\nSELECT pg_advisory_xact_lock_shared(${GATE});`,
    },
  ]);

/** Los índices únicos y válidos que el diario tiene sobre la fecha sola. */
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

/** Cada migración de la carpeta quedó anotada una vez, en orden, y ninguna más. */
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
 * Espera a que `probe` devuelva algo; si no pasa en el plazo, falla diciendo qué esperaba. El
 * plazo queda cerca del de cada prueba (30 s), para que con el equipo cargado venza la prueba y no
 * esta espera.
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

/** El proceso del servidor que corre una sentencia como `pattern`, si hay uno. */
async function runningPid(db: Database, pattern: string): Promise<number | undefined> {
  const result = await db.$client.query<{ pid: number }>(
    `select pid from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid() and state = 'active'
       and query like $1`,
    [pattern],
  );
  return result.rows[0]?.pid;
}

/** Cuántos procesos del servidor esperan un candado en una sentencia como `pattern`. */
async function waitingOn(db: Database, pattern: string): Promise<number> {
  const result = await db.$client.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity
     where datname = current_database() and wait_event_type = 'Lock' and query like $1`,
    [pattern],
  );
  return result.rows[0]?.n ?? 0;
}

/** Para `waitFor`: algo cuando ya hay al menos `wanted` esperando. */
async function atLeast(wanted: number, count: Promise<number>): Promise<true | undefined> {
  return (await count) >= wanted ? true : undefined;
}

/**
 * Lo que hay en el esquema del diario: cada relación con su clase, las columnas del diario y sus
 * índices. Para comparar una base con otra.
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
  // Las tres formas de partir a la vez sobre una base vacía. En las dos últimas, una tercera
  // conexión crea lo que el turno necesita y no confirma: las dos instancias quedan esperando en
  // su propia creación y, al confirmar, las dos se encuentran con que otra ya lo creó.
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

  // La carrera del ADR 0180. Crear el diario mira primero si el nombre de la tabla está
  // tomado y después si lo está el de su tipo de fila. Si la otra creación se confirma justo entre
  // medio, la base contesta «type already exists» (42710). Con la máquina libre ese hueco dura muy
  // poco; `raceInTheGap` lo abre con un freno que no depende de la caché del catálogo de la
  // instancia (ADR 0188) y falla si la instancia no chocó ahí.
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
          // Chocó en el hueco (`raceInTheGap` lo comprueba) y siguió por lo que quedó.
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

  // Decidir por lo que quedó no tapa una falla de verdad: si crear falla y el diario sigue sin
  // estar, la falla llega tal cual. Fija una conducta que ya estaba (ADR 0180).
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
          // La primera aplica todas las migraciones y se queda en la última, con el turno.
          const cut = runMigrations(first, slow.folder);
          cut.catch(() => {});
          const pid = await waitFor("the first instance to reach the slow migration", () =>
            runningPid(t.db, "%pg_sleep(600)%"),
          );
          // La segunda espera su turno.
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
        // De lo que hizo la primera no quedó nada: la segunda aplicó todo, una vez.
        expect(await tableExists(t.db, "mixto_prueba_a_medias")).toBe(false);
        await expectAppliedOnce(t.db);
      });
    },
    DB_TIMEOUT_MS,
  );

  // Arranca un proceso de Node aparte y espera que la base revise la conexión (cada 5 s): pasa
  // de los 30 s de las demás con el equipo cargado. Sin la revisión, la sentencia en curso
  // seguiría diez minutos con el turno tomado y la prueba vencería.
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
          // Si el proceso hijo no llegó, lo que escribió dice por qué.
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
        // El proceso del servidor de la que murió ya no está.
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

  // Con plazos cortos puestos en la base, la segunda instancia espera su turno más que esos plazos
  // y termina; y la migración corre con los plazos de la base, no con los de la espera.
  it(
    "la espera por el turno no tiene plazo, y las migraciones corren con los plazos de la base",
    async () => {
      const holding = migrationsFolderWith([
        {
          tag: "9000_con_plazos",
          sql: [
            `CREATE TABLE "mixto_prueba_plazos" AS SELECT current_setting('lock_timeout') AS lock_timeout, current_setting('statement_timeout') AS statement_timeout;`,
            // Tiene el turno unos cinco segundos, con sentencias que caben en el plazo de la base.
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

  // El turno ordena a quienes lo toman. La versión anterior no lo toma, y la nueva no toma
  // el número de aquella: sobre una base atrasada respecto de las dos, las dos encuentran
  // pendiente la misma migración. Lo que impide que quede aplicada dos veces es el diario, que no
  // admite la misma dos veces (ADR 0054, "Cambios de la revisión").
  it.each([
    { order: "la nueva primero", newFirst: true },
    { order: "la vieja primero", newFirst: false },
  ])(
    "si a la vez migra la versión anterior al #90, una migración que solo cambia datos queda aplicada una vez ($order)",
    async ({ newFirst }) => {
      const pending = dataOnlyFolder();
      await withEmptyDatabase(async (t) => {
        // Una base que migró la versión vieja: su diario es el de drizzle, sin nada más.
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
          // Las dos ya aplicaron la migración, cada una en su transacción. Ahora siguen.
          await gate.query("select pg_advisory_unlock($1)", [GATE]);
          const [ofNew, ofOld] = newFirst ? [first, second] : [second, first];
          await ofNew;
          // La vieja llega a anotar lo que la nueva ya anotó: la base la rechaza y deshace lo
          // que hizo.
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
        // Correrlo otra vez no suma otro índice.
        await runMigrations(ours.db);
        expect(await onceIndexes(ours.db)).toBe(1);
        await expect(
          ours.db.$client.query(
            `insert into drizzle.__drizzle_migrations (hash, created_at)
             select hash, created_at from drizzle.__drizzle_migrations order by id limit 1`,
          ),
        ).rejects.toMatchObject({ code: "23505" });

        // Un diario que ya trae una migración anotada dos veces: no se sigue sobre él.
        await migrateAsBefore90(repeated.db, MIGRATIONS_DIR);
        await repeated.db.$client.query(
          `insert into drizzle.__drizzle_migrations (hash, created_at)
           select hash, created_at from drizzle.__drizzle_migrations order by id desc limit 1`,
        );
        await expect(runMigrations(repeated.db, extra.folder)).rejects.toMatchObject({
          code: "23505",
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

        // Sobre lo que dejó el otro, cada uno aplica solo la que falta.
        await runMigrations(byDrizzle.db, extra.folder);
        await drizzleMigrate(drizzle(ours.db.$client), { migrationsFolder: extra.folder });
        const expected = readMigrationFiles({ migrationsFolder: extra.folder }).map(
          (migration) => ({ hash: migration.hash, created_at: String(migration.folderMillis) }),
        );
        expect(await journalOf(byDrizzle.db)).toEqual(expected);
        expect(await journalOf(ours.db)).toEqual(expected);
        expect(await tableExists(byDrizzle.db, "mixto_prueba_una_mas")).toBe(true);

        // Correrlo otra vez no hace nada.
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

/** Lo que ve quien opera cuando la base no es la de los archivos (ADR 0061). */
describe("las huellas de lo ya aplicado", () => {
  /** La última de las migraciones de verdad, y la primera: los dos extremos de lo aplicado. */
  const FIRST = 0;
  const LAST = EXPECTED.length - 1;

  /** Edita en la copia de una carpeta el archivo de una migración, como lo haría quien la cambia. */
  function edit(folder: string, index: number): string {
    const tag = EXPECTED[index]?.tag ?? "";
    appendFileSync(join(folder, `${tag}.sql`), "\n-- editada después de aplicarse\n");
    return tag;
  }

  /** Falló sin aplicar nada: la migración pendiente no está y el diario es el de antes. */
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
        // El error dice qué migración, qué huella esperaba, cuál encontró y qué hacer.
        expect(error.message).toContain(tag);
        expect(error.message).toContain(edited?.hash);
        expect(error.message).toContain(before[index]?.hash);
        expect(error.message).toContain("ADR 0048");
        // Ni la dirección de la base ni su contraseña, ni el SQL de la migración.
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

  // Volver a una versión anterior de la app después de migrar: la base trae lo que los archivos no
  // tienen. Falla y no aplica nada, tenga o no algo pendiente la versión vieja (ADR 0061): en el
  // primer caso no tiene nada, en los otros dos sí.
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
        // Lo que había hecho la versión nueva queda como estaba: nadie lo tocó.
        if (table !== undefined) expect(await tableExists(t.db, table)).toBe(true);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  // Propuesta (ADR 0061): un archivo con fecha anterior a la última aplicada que la base nunca
  // anotó, drizzle lo saltaría para siempre sin avisar.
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

  // La comparación va dentro del turno: si la hiciera antes, la instancia que espera vería el
  // diario de antes de que la otra anotara, y daría por pendiente lo que la otra ya aplicó con
  // otro SQL.
  it(
    "la instancia que espera el turno compara con lo que la otra dejó anotado, no con lo de antes",
    async () => {
      // Las dos traen una migración con la misma fecha y distinto SQL: solo una puede ser la
      // aplicada. La primera se queda en la compuerta con el turno tomado.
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

  // La base puede traer otro nivel de aislamiento por defecto (lo pone quien la opera, por base o
  // por rol). Con `repeatable read` o `serializable`, una transacción mira la base como estaba en
  // su primera sentencia: si la de migrar tomara ese nivel, la instancia que espera el turno
  // leería el diario de antes de que la otra anotara (ADR 0061, "Cambios de la revisión").
  describe.each(["repeatable read", "serializable"])("con la base en %s por defecto", (level) => {
    /** Una base de prueba cuyas conexiones nuevas parten con ese nivel de aislamiento. */
    async function createDatabaseAt(): Promise<TestDatabase> {
      const t = await createTestDatabase();
      const name = new URL(t.url).pathname.slice(1);
      await t.db.$client.query(
        `alter database "${name}" set default_transaction_isolation = '${level}'`,
      );
      return t;
    }

    // Volver a la versión anterior mientras la nueva todavía migra: la anterior espera el turno
    // sin nada pendiente. Tiene que ver lo que la nueva anotó y negarse, no terminar en verde.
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

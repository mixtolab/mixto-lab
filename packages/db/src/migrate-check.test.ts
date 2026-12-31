/**
 * The startup check of the app that does not migrate (ADR 0065), against a real database: which
 * databases it lets through, which it stops, that it takes no lock and writes nothing, and that
 * what it says brings no secrets or the database address.
 *
 * Each test creates its own databases inside the body, so it carries its own deadline (ADR 0042).
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { closeDatabase, createDatabase } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { checkMigrations, MIGRATION_CHECK_TIMEOUT_MS, MigrationCheckError } from "./migrate-check";
import { expectedMigrations, MigrationJournalError } from "./migrate-journal";
import {
  createTestDatabase,
  dropRoleIfExists,
  migrationsFolderWith,
  type TestDatabase,
} from "./test-database";

const DB_TIMEOUT_MS = 30_000;
const JOURNAL = '"drizzle"."__drizzle_migrations"';
const EXPECTED = expectedMigrations(
  MIGRATIONS_DIR,
  readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR }),
);
const NEWER = [
  { tag: "9000_de_una_version_mas_nueva", sql: 'CREATE TABLE "mixto_prueba_nueva" (n integer);' },
];

async function journalRows(t: TestDatabase) {
  return (await t.db.$client.query(`select hash, created_at::text from ${JOURNAL} order by id`))
    .rows;
}

/** Fails with `MigrationJournalError` and returns the error to look at what it says. */
async function journalFailure(pool: Pick<Pool, "query">, folder?: string) {
  const error = await checkMigrations(pool, folder).then(
    () => undefined,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(MigrationJournalError);
  if (!(error instanceof MigrationJournalError)) throw new Error("unreachable");
  return error;
}

describe("la comprobación de arranque", () => {
  it(
    "con la base al día pasa, y no cambia nada",
    async () => {
      const t = await createTestDatabase();
      try {
        const before = await journalRows(t);
        await expect(checkMigrations(t.db.$client)).resolves.toBeUndefined();
        expect(await journalRows(t)).toEqual(before);
      } finally {
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "con la base migrada por una versión más nueva falla y nombra la migración que no conoce",
    async () => {
      const t = await createTestDatabase();
      const newer = migrationsFolderWith(NEWER);
      try {
        await runMigrations(t.db, newer.folder);
        const error = await journalFailure(t.db.$client);
        expect(error.problems.map((problem) => problem.kind)).toEqual(["unknown"]);
        expect(error.message).toContain("this version has no file for");
        expect(error.message).toContain("run the version that migrated it");
      } finally {
        newer.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "con una migración pendiente falla, la nombra y dice que hay que migrar antes de publicar",
    async () => {
      const t = await createTestDatabase();
      const pending = migrationsFolderWith(NEWER);
      try {
        const error = await journalFailure(t.db.$client, pending.folder);
        expect(error.problems).toMatchObject([
          { kind: "pending", tag: "9000_de_una_version_mas_nueva" },
        ]);
        expect(error.message).toContain("9000_de_una_version_mas_nueva");
        expect(error.message).toContain("Run the migration with the direct database address");
        // Checking applied nothing.
        const tables = await t.db.$client.query(
          "select 1 from pg_tables where tablename = 'mixto_prueba_nueva'",
        );
        expect(tables.rowCount).toBe(0);
      } finally {
        pending.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "una base sin migrar (sin el diario ni su esquema) tiene todo pendiente, y comprobar no los crea",
    async () => {
      const t = await createTestDatabase({ migrate: false });
      try {
        const error = await journalFailure(t.db.$client);
        expect(error.problems).toHaveLength(EXPECTED.length);
        expect(error.problems.every((problem) => problem.kind === "pending")).toBe(true);
        const schema = await t.db.$client.query(
          "select 1 from pg_namespace where nspname = 'drizzle'",
        );
        expect(schema.rowCount).toBe(0);
      } finally {
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it.each([
    ["la primera", 0],
    ["la última", EXPECTED.length - 1],
  ])(
    "con %s migración aplicada y editada en los archivos falla y trae las dos huellas",
    async (_which, index) => {
      const t = await createTestDatabase();
      const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
      try {
        cpSync(MIGRATIONS_DIR, folder, { recursive: true });
        const tag = EXPECTED[index]?.tag ?? "";
        appendFileSync(join(folder, `${tag}.sql`), "\n-- editada después de aplicarse\n");
        const error = await journalFailure(t.db.$client, folder);
        expect(error.problems).toMatchObject([{ kind: "edited", tag }]);
        expect(error.message).toContain(EXPECTED[index]?.hash);
      } finally {
        rmSync(folder, { recursive: true, force: true });
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "no toma el turno ni ningún candado de escritura: termina aunque otra conexión tenga el turno",
    async () => {
      const t = await createTestDatabase();
      const holder = await t.db.$client.connect();
      const probe = await t.db.$client.connect();
      try {
        // The turn of whoever migrates (ADR 0054). If the check asked for it, it would wait without
        // a deadline.
        await holder.query("begin");
        await holder.query(`lock table ${JOURNAL} in exclusive mode`);
        await expect(checkMigrations(t.db.$client)).resolves.toBeUndefined();

        // And what its statement takes: inside a test transaction the locks are still there after
        // reading, and they are seen in `pg_locks`. Only the weakest, on the journal and its index.
        const pid = (await probe.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]
          ?.pid;
        await probe.query("begin");
        await checkMigrations({ query: probe.query.bind(probe) as Pool["query"] });
        const locks = (
          await t.db.$client.query<{ locktype: string; mode: string; granted: boolean }>(
            "select locktype, mode, granted from pg_locks where pid = $1 and locktype not in ('virtualxid')",
            [pid],
          )
        ).rows;
        await probe.query("rollback");
        expect(locks.length).toBeGreaterThan(0);
        expect(locks.every((lock) => lock.granted && lock.mode === "AccessShareLock")).toBe(true);
        expect(locks.some((lock) => lock.locktype === "advisory")).toBe(false);
      } finally {
        await holder.query("rollback").catch(() => {});
        holder.release();
        probe.release();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "manda una sola sentencia, un select, y la hace una credencial que solo puede leer el diario",
    async () => {
      const t = await createTestDatabase();
      const role = `mixto_lectura_${randomBytes(4).toString("hex")}`;
      const password = randomBytes(8).toString("hex");
      const name = new URL(t.url).pathname.slice(1);
      let reader: ReturnType<typeof createDatabase> | undefined;
      try {
        const admin = t.db.$client;
        await admin.query(`create role "${role}" login password '${password}'`);
        await admin.query(`grant connect on database "${name}" to "${role}"`);
        await admin.query(`grant usage on schema drizzle to "${role}"`);
        await admin.query(`grant select on ${JOURNAL} to "${role}"`);
        const url = new URL(t.url);
        url.username = role;
        url.password = password;
        reader = createDatabase(url.toString(), { poolMax: 1 });

        const sent: string[] = [];
        const recording = {
          query: ((text: string) => {
            sent.push(text);
            return reader?.$client.query(text);
          }) as Pool["query"],
        };
        await expect(checkMigrations(recording)).resolves.toBeUndefined();
        expect(sent).toHaveLength(1);
        expect(sent[0]?.trimStart().toLowerCase()).toMatch(/^select /);
        // The credential cannot write: if the check wrote, this would have stopped it.
        await expect(reader.$client.query(`delete from ${JOURNAL}`)).rejects.toMatchObject({
          code: "42501",
        });
      } finally {
        if (reader) await closeDatabase(reader);
        await t.db.$client.query(`drop owned by "${role}"`).catch(() => {});
        await dropRoleIfExists(t.db.$client, role);
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );
});

describe("lo que dice la comprobación no trae secretos ni la dirección de la base", () => {
  it(
    "el error del diario no trae la dirección, la clave ni la ruta de los archivos",
    async () => {
      const t = await createTestDatabase();
      const newer = migrationsFolderWith(NEWER);
      try {
        await runMigrations(t.db, newer.folder);
        const error = await journalFailure(t.db.$client);
        const url = new URL(t.url);
        const shown = JSON.stringify({ message: error.message, details: error.details });
        for (const secret of [
          t.url,
          url.password,
          url.host,
          url.pathname.slice(1),
          MIGRATIONS_DIR,
        ]) {
          expect(secret).not.toBe("");
          expect(shown).not.toContain(secret);
        }
      } finally {
        newer.remove();
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it.each([
    ["la base no contesta", "postgres://appuser:clave-secreta-4471@127.0.0.1:1/nombre_secreto"],
  ])(
    "si %s, no pudo comprobar y el error no trae host, puerto, usuario, clave ni base",
    async (_case, address) => {
      const db = createDatabase(address, { poolMax: 1, onPoolError: () => {} });
      try {
        const error = await checkMigrations(db.$client).then(
          () => undefined,
          (failure: unknown) => failure,
        );
        expect(error).toBeInstanceOf(MigrationCheckError);
        if (!(error instanceof MigrationCheckError)) throw new Error("unreachable");
        const shown = JSON.stringify({
          message: error.message,
          details: error.details,
          cause: error.cause,
        });
        for (const secret of [
          "127.0.0.1",
          ":1/",
          "appuser",
          "clave-secreta-4471",
          "nombre_secreto",
        ]) {
          expect(shown).not.toContain(secret);
        }
        expect(error.message).toContain("does not serve requests");
      } finally {
        await closeDatabase(db);
      }
    },
    DB_TIMEOUT_MS,
  );

  it.each(["DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"])(
    "keeps the TLS code %s, which says what is wrong with the certificate",
    async (code) => {
      const failure = Object.assign(new Error("certificate of db.internal"), { code });
      const error = await checkMigrations({
        query: (() => Promise.reject(failure)) as Pool["query"],
      }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(MigrationCheckError);
      if (!(error instanceof MigrationCheckError)) throw new Error("unreachable");
      expect(error.details).toEqual({ code });
      expect(error.message).not.toContain("db.internal");
    },
  );

  it("si los archivos de migraciones no están, no comprueba y no dice la ruta", async () => {
    const missing = join(tmpdir(), `mixto-sin-migraciones-${randomBytes(4).toString("hex")}`);
    const error = await checkMigrations(
      { query: (() => Promise.reject(new Error("no"))) as Pool["query"] },
      missing,
    ).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(MigrationCheckError);
    if (!(error instanceof MigrationCheckError)) throw new Error("unreachable");
    expect(error.message).toContain("migration files");
    expect(error.message).not.toContain(missing);
  });
});

describe("la comprobación no espera a la base sin plazo (ADR 0065, cambios de la revisión)", () => {
  /** Fails with `MigrationCheckError` and returns the error to look at what it says. */
  async function checkFailure(pool: Pick<Pool, "query">, timeoutMs: number) {
    const error = await checkMigrations(pool, MIGRATIONS_DIR, timeoutMs).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(MigrationCheckError);
    if (!(error instanceof MigrationCheckError)) throw new Error("unreachable");
    return error;
  }

  it("el plazo de fábrica es corto: segundos, no minutos", () => {
    expect(MIGRATION_CHECK_TIMEOUT_MS).toBeGreaterThan(0);
    expect(MIGRATION_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it("si la lectura no termina nunca, falla con `TIMEOUT` y no se queda esperando", async () => {
    const never = { query: (() => new Promise(() => {})) as Pool["query"] };
    const error = await checkFailure(never, 50);
    expect(error.details).toEqual({ code: "TIMEOUT" });
    expect(error.message).toContain("(TIMEOUT)");
    expect(error.message).toContain("does not serve requests");
  });

  it("si la lectura falla después de vencido el plazo, esa falla no queda sin recibir", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let fail: (error: Error) => void = () => {};
      const late = {
        query: (() =>
          new Promise((_resolve, reject) => {
            fail = reject;
          })) as Pool["query"],
      };
      const error = await checkFailure(late, 20);
      expect(error.details).toEqual({ code: "TIMEOUT" });
      fail(new Error("connect ECONNREFUSED 10.1.2.3:5432"));
      // A rejection without being received is reported on emptying the promise queue: two turns are
      // enough.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });

  it(
    "si la lectura termina a tiempo, el plazo no deja nada andando",
    async () => {
      const t = await createTestDatabase();
      try {
        await expect(checkMigrations(t.db.$client, MIGRATIONS_DIR, 5_000)).resolves.toBeUndefined();
      } finally {
        await t.drop();
      }
    },
    DB_TIMEOUT_MS,
  );

  it(
    "una base que acepta la conexión y no contesta: falla con `TIMEOUT`, sin host, puerto ni clave",
    async () => {
      // A real server that receives the connection and stays silent, on a port the system gives: it
      // is what the app sees with a stuck connection pooler.
      const sockets: Socket[] = [];
      let arrived: () => void = () => {};
      const connected = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const mute = createServer((socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        arrived();
      });
      await new Promise<void>((resolve) => mute.listen(0, "127.0.0.1", resolve));
      const address = mute.address();
      if (address === null || typeof address === "string") throw new Error("unreachable");
      const db = createDatabase(
        `postgres://usuario_mudo:clave-muda-5512@127.0.0.1:${address.port}/base_muda`,
        { poolMax: 1, onPoolError: () => {} },
      );
      try {
        const error = await checkFailure(db.$client, 300);
        // The connection really reached the mute server. It is waited for and not counted: with the
        // machine loaded the deadline may expire before the server notes it.
        await connected;
        const shown = JSON.stringify({
          message: error.message,
          details: error.details,
          cause: error.cause,
        });
        expect(shown).toContain("TIMEOUT");
        for (const secret of [
          "127.0.0.1",
          String(address.port),
          "usuario_mudo",
          "clave-muda-5512",
          "base_muda",
        ]) {
          expect(shown).not.toContain(secret);
        }
      } finally {
        // First the half-done connection is cut: that way the pool no longer has anything open to
        // close.
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => mute.close(() => resolve()));
        await closeDatabase(db);
      }
    },
    DB_TIMEOUT_MS,
  );
});

/**
 * La migración "query_person_limits" (tarea 24, ADR 0114): `query_slot` pasa a decir de quién es
 * cada lugar y con qué topes se tomó, y nace `query_person_lock`. Los lugares son préstamos con
 * vencimiento: la migración los vacía, y las consultas largas abiertas que apuntaban a uno dejan de
 * apuntarle. Se aplica sobre una base escrita como la escribe main (con lugares vigentes y
 * consultas que los apuntan), dos veces seguidas, y sin errores.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Database } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { createTestDatabase, type TestDatabase } from "./test-database";

const TAG = "query_person_limits";

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

/** Copia de la carpeta de migraciones con solo las anteriores a esta, buscada por su nombre. */
function migrationsBefore(): string {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  mkdirSync(join(folder, "meta"));
  const journal: Journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  );
  const cut = journal.entries.findIndex((entry) => entry.tag.endsWith(`_${TAG}`));
  if (cut < 0) throw new Error(`No está la migración ${TAG} en el diario`);
  const entries = journal.entries.slice(0, cut);
  for (const entry of entries) {
    cpSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

async function columnsOf(db: Database, table: string): Promise<string[]> {
  const result = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = ${table} order by column_name`);
  return (result.rows as { column_name: string }[]).map((r) => r.column_name);
}

/** Lo que main escribía: un espacio, una conexión, lugares vigentes y consultas que los apuntan. */
async function seed(db: Database, slug: string) {
  const workspaceId = uuidv7();
  const userId = uuidv7();
  const connectionId = uuidv7();
  await db.execute(sql`
    insert into workspace (id, slug, name, timezone, locale, currency, week_start)
    values (${workspaceId}, ${slug}, 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified)
    values (${userId}, 'Pide', ${`pide-${userId}@ejemplo.test`}, true)`);
  await db.execute(sql`
    insert into connection (id, workspace_id, name, connector_id, settings_version, config)
    values (${connectionId}, ${workspaceId}, 'Fuente', 'files', 1, '{}'::jsonb)`);
  const slots = { running: uuidv7(), waiting: uuidv7(), finished: uuidv7() };
  for (const [state, id] of [
    ["running", slots.running],
    ["waiting", slots.waiting],
    ["running", slots.finished],
  ] as const) {
    await db.execute(sql`
      insert into query_slot (id, connection_id, state, expires_at)
      values (${id}, ${connectionId}, ${state}, now() + interval '1 hour')`);
  }
  const jobs = { running: uuidv7(), queued: uuidv7(), done: uuidv7() };
  await db.execute(sql`
    insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version, slot_id, lease_until)
    values (${jobs.running}, ${workspaceId}, ${userId}, 'editor', ${connectionId}, 'running', 'sellado', 3, ${slots.running}, now() + interval '1 minute')`);
  await db.execute(sql`
    insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version, slot_id)
    values (${jobs.queued}, ${workspaceId}, ${userId}, 'editor', ${connectionId}, 'queued', 'sellado', 3, ${slots.waiting})`);
  await db.execute(sql`
    insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request_version, slot_id, finished_at)
    values (${jobs.done}, ${workspaceId}, ${userId}, 'editor', ${connectionId}, 'succeeded', 3, ${slots.finished}, now())`);
  return { workspaceId, userId, connectionId, jobs };
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de los topes por persona", { timeout: 30_000 }, () => {
  it("sobre una base vacía: agrega las columnas y la tabla, y se puede aplicar otra vez", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    expect(await columnsOf(db, "query_slot")).not.toContain("user_id");
    expect(await columnsOf(db, "query_person_lock")).toEqual([]);

    await runMigrations(db);
    await runMigrations(db);
    expect(await columnsOf(db, "query_slot")).toEqual(
      expect.arrayContaining(["user_id", "background", "max_concurrent", "max_per_person"]),
    );
    expect(await columnsOf(db, "query_person_lock")).toEqual(["created_at", "user_id"]);
  });

  it("sobre una base con lugares vigentes y consultas que los apuntan: pasa sin errores y deja todo recuperable", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { jobs, connectionId } = await seed(db, "conv-0034");

    await runMigrations(db);
    await runMigrations(db);

    // Los lugares vigentes se vaciaron: cada uno pasa a decir de quién es y no hay a quién atribuir.
    const slots = await db.execute(sql`select count(*)::int as n from query_slot`);
    expect(slots.rows[0]).toEqual({ n: 0 });
    // Las consultas abiertas dejan de apuntar a un lugar que ya no existe: al reclamarlas piden uno
    // nuevo. La que ya terminó conserva su rastro.
    const rows = await db.execute(sql`
      select id, status, slot_id from query_job where connection_id = ${connectionId}`);
    const byId = new Map(
      (rows.rows as { id: string; status: string; slot_id: string | null }[]).map((r) => [r.id, r]),
    );
    expect(byId.get(jobs.running)).toMatchObject({ status: "running", slot_id: null });
    expect(byId.get(jobs.queued)).toMatchObject({ status: "queued", slot_id: null });
    expect(byId.get(jobs.done)?.status).toBe("succeeded");
    expect(byId.get(jobs.done)?.slot_id).not.toBeNull();
  });

  it("desde la migración, un lugar sin persona ni topes no entra, y la persona se va con sus lugares", async () => {
    t = await createTestDatabase();
    const db = t.db;
    const { userId, connectionId } = await seed2(db);
    await expect(
      db.execute(sql`
        insert into query_slot (id, connection_id, state, expires_at)
        values (${uuidv7()}, ${connectionId}, 'running', now() + interval '1 hour')`),
    ).rejects.toThrow();
    await db.execute(sql`insert into query_person_lock (user_id) values (${userId})`);
    await db.execute(sql`
      insert into query_slot (id, connection_id, user_id, max_concurrent, max_per_person, state, expires_at)
      values (${uuidv7()}, ${connectionId}, ${userId}, 4, 6, 'running', now() + interval '1 hour')`);
    await expect(
      db.execute(sql`
        insert into query_slot (id, connection_id, user_id, max_concurrent, max_per_person, state, expires_at)
        values (${uuidv7()}, ${connectionId}, ${userId}, 0, 6, 'running', now() + interval '1 hour')`),
    ).rejects.toMatchObject({ cause: { constraint: "query_slot_limits_check" } });
    // Quitar a la persona se lleva su candado y sus lugares.
    await db.execute(sql`delete from "user" where id = ${userId}`);
    const left = await db.execute(sql`
      select (select count(*) from query_slot)::int as slots,
             (select count(*) from query_person_lock)::int as locks`);
    expect(left.rows[0]).toEqual({ slots: 0, locks: 0 });
  });
});

describe("una instancia vieja que inserta un lugar en medio de la migración", {
  timeout: 30_000,
}, () => {
  it("espera a que la migración confirme: no la hace fallar, y su lugar no entra", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { connectionId } = await seed(db, "conv-0034-medio");
    // Las sentencias de la migración, una por una, como las corre el migrador dentro de su transacción.
    const text = readFileSync(join(MIGRATIONS_DIR, "0034_query_person_limits.sql"), "utf8");
    const statements = text
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    const emptied = statements.findIndex((statement) =>
      /^DELETE FROM "query_slot"/m.test(statement),
    );
    expect(emptied).toBeGreaterThanOrEqual(0);

    const migrating = await db.$client.connect();
    const old = await db.$client.connect();
    try {
      await migrating.query("begin");
      // Hasta vaciar los lugares, inclusive.
      for (const statement of statements.slice(0, emptied + 1)) await migrating.query(statement);
      // La instancia vieja inserta un lugar con la forma de antes, justo en medio.
      const pid = Number((await old.query("select pg_backend_pid() as pid")).rows[0]?.pid);
      let settled: "waiting" | "inserted" | "rejected" = "waiting";
      const inserting = old
        .query(
          `insert into query_slot (id, connection_id, state, expires_at)
           values ($1, $2, 'running', now() + interval '1 hour')`,
          [uuidv7(), connectionId],
        )
        .then(
          () => {
            settled = "inserted";
          },
          () => {
            settled = "rejected";
          },
        );
      // El hecho que se espera: la inserción está esperando un candado (o ya terminó, y eso es lo
      // que da rojo sin el candado de la migración).
      for (;;) {
        const blocked = await db.execute(sql`
          select 1 from pg_stat_activity where pid = ${pid} and wait_event_type = 'Lock'`);
        if (blocked.rows.length > 0 || settled !== "waiting") break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(settled, "la inserción no esperó a la migración").toBe("waiting");
      // La migración sigue y confirma sin error.
      for (const statement of statements.slice(emptied + 1)) await migrating.query(statement);
      await migrating.query("commit");
      await inserting;
      // La inserción, con la forma vieja, ya no vale: falta la persona. No dejó nada.
      expect(settled).toBe("rejected");
      const left = await db.execute(sql`select count(*)::int as n from query_slot`);
      expect(left.rows[0]).toEqual({ n: 0 });
      const columns = await columnsOf(db, "query_slot");
      expect(columns).toEqual(expect.arrayContaining(["user_id", "max_concurrent"]));
    } finally {
      await migrating.query("rollback").catch(() => {});
      migrating.release();
      old.release();
    }
  });
});

async function seed2(db: Database) {
  const workspaceId = uuidv7();
  const userId = uuidv7();
  const connectionId = uuidv7();
  await db.execute(sql`
    insert into workspace (id, slug, name, timezone, locale, currency, week_start)
    values (${workspaceId}, ${`ws-${workspaceId.slice(-8)}`}, 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified)
    values (${userId}, 'Pide', ${`pide-${userId}@ejemplo.test`}, true)`);
  await db.execute(sql`
    insert into connection (id, workspace_id, name, connector_id, settings_version, config)
    values (${connectionId}, ${workspaceId}, 'Fuente', 'files', 1, '{}'::jsonb)`);
  return { userId, connectionId };
}

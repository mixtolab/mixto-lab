/**
 * The migration "catalog_snapshot_revision" (ADR 0078) adds to the catalog snapshot the `revision`
 * column, a random value the database changes on each write of the row. It is applied on an empty
 * database and on one with snapshots, twice in a row: each snapshot that already existed receives
 * its value and nothing else changes. Afterwards, every write of the row leaves a new value, also
 * two writes of the same transaction with the same time, which is what the transaction number
 * (`xmin`) did not separate.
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

const TAG = "catalog_snapshot_revision";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

/** A copy of the migrations folder with only those before this one, searched by its name. */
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

async function columnsOf(db: Database): Promise<string[]> {
  const result = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = 'catalog_snapshot' order by column_name`);
  return (result.rows as { column_name: string }[]).map((r) => r.column_name);
}

type Row = Record<string, unknown>;

async function snapshots(db: Database, workspaceId: string): Promise<Row[]> {
  const result = await db.execute(
    sql`select * from catalog_snapshot where workspace_id = ${workspaceId} order by connection_id`,
  );
  return result.rows as Row[];
}

const withoutRevision = (rows: Row[]): Row[] =>
  rows.map(({ revision: _revision, ...rest }) => rest);
const revisions = (rows: Row[]): string[] => rows.map((row) => String(row.revision));

/** A workspace with `count` connections, each with its snapshot, all written in one statement. */
async function seed(db: Database, slug: string, count: number) {
  const workspaceId = uuidv7();
  await db.execute(sql`
    insert into workspace (id, slug, name, timezone, locale, currency, week_start)
    values (${workspaceId}, ${slug}, 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
  const connectionIds = Array.from({ length: count }, () => uuidv7());
  for (const [i, id] of connectionIds.entries()) {
    await db.execute(sql`
      insert into connection (id, workspace_id, name, connector_id, settings_version, config)
      values (${id}, ${workspaceId}, ${`Fuente ${i}`}, 'files', 1, '{}'::jsonb)`);
  }
  return { workspaceId, connectionIds };
}

const content = (n: number) =>
  JSON.stringify({
    schemaVersion: 1,
    truncated: false,
    resources: Array.from({ length: n }, (_, i) => ({ path: ["tienda", `tabla_${i}`] })),
  });

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de la versión de la foto del catálogo", { timeout: 30_000 }, () => {
  it("sobre una base vacía: agrega la columna y se puede aplicar otra vez", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    expect(await columnsOf(db)).not.toContain("revision");

    await runMigrations(db);
    await runMigrations(db);
    expect(await columnsOf(db)).toContain("revision");
    const nullable = await db.execute(sql`
      select is_nullable from information_schema.columns
      where table_name = 'catalog_snapshot' and column_name = 'revision'`);
    expect(nullable.rows).toEqual([{ is_nullable: "NO" }]);
  });

  it("sobre una base con fotos: cada una recibe su valor y nada más cambia", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { workspaceId, connectionIds } = await seed(db, "conv-0030", 6);
    // All in one statement and with the same time: they are left with the same `xmin` and the same
    // `read_at`.
    await db.execute(sql`
      insert into catalog_snapshot (connection_id, workspace_id, content, resource_count, truncated, connector_id, read_at)
      select c.id, c.workspace_id, ${content(2)}::jsonb, 2, false, 'files', '2026-03-01 10:00:00+00'
      from connection c where c.workspace_id = ${workspaceId}`);
    const before = await snapshots(db, workspaceId);
    expect(before).toHaveLength(connectionIds.length);

    await runMigrations(db);
    const first = await snapshots(db, workspaceId);
    await runMigrations(db);
    const second = await snapshots(db, workspaceId);

    expect(withoutRevision(first)).toEqual(before);
    for (const revision of revisions(first)) expect(revision).toMatch(UUID);
    // One per snapshot: none shares its value with another.
    expect(new Set(revisions(first)).size).toBe(connectionIds.length);
    // Applying it again touches nothing: neither the rows nor their values.
    expect(second).toEqual(first);
  });

  it("después, toda escritura de la fila deja un valor nuevo", async () => {
    t = await createTestDatabase();
    const db = t.db;
    const { workspaceId, connectionIds } = await seed(db, "conv-0030-escrituras", 1);
    const connectionId = connectionIds[0] ?? "";
    const seen: string[] = [];
    const read = async () => {
      const [revision] = revisions(await snapshots(db, workspaceId));
      if (!revision) throw new Error("no hay foto");
      seen.push(revision);
      return revision;
    };
    // The same as the refresh does: insert, or replace if there was one.
    const refresh = (n: number) => sql`
      insert into catalog_snapshot (connection_id, workspace_id, content, resource_count, truncated, connector_id, read_at)
      values (${connectionId}, ${workspaceId}, ${content(n)}::jsonb, ${n}, false, 'files', '2026-03-01 10:00:00+00')
      on conflict (connection_id) do update set
        content = excluded.content, resource_count = excluded.resource_count, read_at = excluded.read_at`;

    await db.execute(refresh(2));
    expect(await read()).toMatch(UUID);
    // Replace with other content, and with the same content and the same time.
    await db.execute(refresh(3));
    await read();
    await db.execute(refresh(3));
    await read();
    // A statement that changes nothing also counts as a write.
    await db.execute(
      sql`update catalog_snapshot set truncated = truncated where connection_id = ${connectionId}`,
    );
    await read();
    // Whoever writes cannot fix the value: the database overwrites it, on inserting and on
    // updating.
    const fixed = "00000000-0000-4000-8000-000000000000";
    await db.execute(
      sql`update catalog_snapshot set revision = ${fixed} where connection_id = ${connectionId}`,
    );
    expect(await read()).not.toBe(fixed);
    await db.execute(sql`delete from catalog_snapshot where connection_id = ${connectionId}`);
    await db.execute(sql`
      insert into catalog_snapshot (connection_id, workspace_id, content, resource_count, truncated, connector_id, revision)
      values (${connectionId}, ${workspaceId}, ${content(1)}::jsonb, 1, false, 'files', ${fixed})`);
    expect(await read()).not.toBe(fixed);

    // Two writes of the same transaction, with the same time: same `xmin` and same `read_at`, which
    // is what a database restore leaves, and even so two different values.
    const marks: { xmin: string; readAt: string }[] = [];
    await db.transaction(async (tx) => {
      for (const n of [4, 5]) {
        await tx.execute(sql`
          update catalog_snapshot set content = ${content(n)}::jsonb, resource_count = ${n}, read_at = '2026-03-01 10:00:00+00'
          where connection_id = ${connectionId}`);
        const result = await tx.execute(sql`
          select xmin::text as xmin, read_at::text as "readAt", revision::text as revision
          from catalog_snapshot where connection_id = ${connectionId}`);
        const row = result.rows[0] as { xmin: string; readAt: string; revision: string };
        marks.push({ xmin: row.xmin, readAt: row.readAt });
        seen.push(row.revision);
      }
    });
    // Without this the test would show nothing: the two writes have to match in the old.
    expect(marks[1]).toEqual(marks[0]);

    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("vaciar `read_by` al borrar a quien leyó también cambia el valor", async () => {
    t = await createTestDatabase();
    const db = t.db;
    const { workspaceId, connectionIds } = await seed(db, "conv-0030-fk", 1);
    const connectionId = connectionIds[0] ?? "";
    const userId = uuidv7();
    await db.execute(sql`
      insert into "user" (id, email, name) values (${userId}, 'lee-0030@ejemplo.test', 'Lee')`);
    await db.execute(sql`
      insert into catalog_snapshot (connection_id, workspace_id, content, resource_count, truncated, connector_id, read_by)
      values (${connectionId}, ${workspaceId}, ${content(1)}::jsonb, 1, false, 'files', ${userId})`);
    const [before] = await snapshots(db, workspaceId);
    await db.execute(sql`delete from "user" where id = ${userId}`);
    const [after] = await snapshots(db, workspaceId);
    expect(after?.read_by).toBeNull();
    expect(after?.revision).not.toBe(before?.revision);
  });
});

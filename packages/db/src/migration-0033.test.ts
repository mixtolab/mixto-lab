/**
 * The migration "cache_stale_and_refresh" (task 31, ADR 0111) adds to the dataset the option of
 * serving the expired (`cache_stale_seconds`) and to the long query the key of its refresh
 * (`refresh_key`) with its unique index. It is applied on an empty database and on one with
 * datasets and long queries, twice in a row: what there was does not change, it is left without
 * option and without key (refreshing the expired is opt-in), and from then on its constraints hold.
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

const TAG = "cache_stale_and_refresh";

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

async function columnsOf(db: Database, table: string): Promise<string[]> {
  const result = await db.execute(sql`
    select column_name from information_schema.columns
    where table_name = ${table} order by column_name`);
  return (result.rows as { column_name: string }[]).map((r) => r.column_name);
}

/** A workspace with a connection, a dataset and a long query, written before the migration. */
async function seed(db: Database, slug: string) {
  const workspaceId = uuidv7();
  const userId = uuidv7();
  const connectionId = uuidv7();
  const datasetId = uuidv7();
  const jobId = uuidv7();
  await db.execute(sql`
    insert into workspace (id, slug, name, timezone, locale, currency, week_start)
    values (${workspaceId}, ${slug}, 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified)
    values (${userId}, 'Pide', ${`pide-${userId}@ejemplo.test`}, true)`);
  await db.execute(sql`
    insert into connection (id, workspace_id, name, connector_id, settings_version, config)
    values (${connectionId}, ${workspaceId}, 'Fuente', 'files', 1, '{}'::jsonb)`);
  await db.execute(sql`
    insert into dataset (id, workspace_id, connection_id, name, cache_policy, cache_seconds)
    values (${datasetId}, ${workspaceId}, ${connectionId}, 'Ventas', 'duration', 600)`);
  await db.execute(sql`
    insert into query_job (id, workspace_id, user_id, origin, connection_id, status, request, request_version)
    values (${jobId}, ${workspaceId}, ${userId}, 'editor', ${connectionId}, 'queued', 'sellado', 3)`);
  return { workspaceId, userId, connectionId, datasetId, jobId };
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de servir lo vencido y del refresco", { timeout: 30_000 }, () => {
  it("sobre una base vacía: agrega las dos columnas y se puede aplicar otra vez", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    expect(await columnsOf(db, "dataset")).not.toContain("cache_stale_seconds");
    expect(await columnsOf(db, "query_job")).not.toContain("refresh_key");

    await runMigrations(db);
    await runMigrations(db);
    expect(await columnsOf(db, "dataset")).toContain("cache_stale_seconds");
    expect(await columnsOf(db, "query_job")).toContain("refresh_key");
  });

  it("sobre una base con datasets y consultas largas: nada cambia y todo queda sin servir lo vencido", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { workspaceId, datasetId, jobId } = await seed(db, "conv-0033");
    const datasetBefore = await db.execute(sql`select * from dataset where id = ${datasetId}`);
    const jobBefore = await db.execute(sql`select * from query_job where id = ${jobId}`);

    await runMigrations(db);
    await runMigrations(db);
    const datasetAfter = await db.execute(sql`
      select cache_stale_seconds, cache_policy, cache_seconds from dataset where id = ${datasetId}`);
    expect(datasetAfter.rows).toEqual([
      { cache_stale_seconds: null, cache_policy: "duration", cache_seconds: 600 },
    ]);
    const jobAfter = await db.execute(sql`
      select refresh_key, status, request, request_version from query_job where id = ${jobId}`);
    expect(jobAfter.rows).toEqual([
      { refresh_key: null, status: "queued", request: "sellado", request_version: 3 },
    ]);
    // The rest of each row stays as it was.
    const strip = (rows: unknown[], drop: string[]) =>
      (rows as Record<string, unknown>[]).map((row) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => !drop.includes(key))),
      );
    expect(
      strip((await db.execute(sql`select * from dataset where id = ${datasetId}`)).rows, [
        "cache_stale_seconds",
      ]),
    ).toEqual(datasetBefore.rows);
    // `runMigrations` also applies the migrations that came after this one. 0034 adds to
    // `query_job` the `claimed_at` column (ADR 0114): it is taken out of the comparison, and it is
    // checked apart that it was left empty in a row that was already there.
    const jobNow = (await db.execute(sql`select * from query_job where id = ${jobId}`)).rows;
    expect((jobNow as Record<string, unknown>[]).map((row) => row.claimed_at)).toEqual([null]);
    expect(strip(jobNow, ["refresh_key", "claimed_at"])).toEqual(jobBefore.rows);
    expect(workspaceId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

/**
 * The migration "confirmed_columns" (ADR 0349) adds to each rule of a dataset's access the version
 * with which someone confirmed it. Only the names that say a place need it: of what was already
 * marked, those take the last version there was when they were saved, and the rest are left empty.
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

const TAG = "confirmed_columns";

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
  if (cut < 0) throw new Error(`The migration ${TAG} is not in the journal`);
  const entries = journal.entries.slice(0, cut);
  for (const entry of entries) {
    cpSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

/** A dataset with two versions, of 10:00 and 12:00, and the rules saved at the given hours. */
async function seed(db: Database, classes: [column: string, at: string][], rowAt: string) {
  const [workspaceId, connectionId, datasetId, attributeId] = [1, 2, 3, 4].map(() => uuidv7());
  const versions = [uuidv7(), uuidv7()] as const;
  const at = (hour: string) => `2026-05-04T${hour}:00Z`;
  await db.execute(sql`
    insert into workspace (id, slug, name, timezone, locale, currency, week_start)
    values (${workspaceId}, 'conv-0054', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
  await db.execute(sql`
    insert into connection (id, workspace_id, name, connector_id, settings_version, config)
    values (${connectionId}, ${workspaceId}, 'Fuente', 'files', 1, '{}'::jsonb)`);
  await db.execute(sql`
    insert into dataset (id, workspace_id, connection_id, name)
    values (${datasetId}, ${workspaceId}, ${connectionId}, 'Ventas')`);
  for (const [index, hour] of ["10:00", "12:00"].entries()) {
    await db.execute(sql`
      insert into dataset_version (id, workspace_id, dataset_id, number, query_text, definition, created_at)
      values (${versions[index]}, ${workspaceId}, ${datasetId}, ${index + 1}, 'select 1',
              '{"schemaVersion": 1}'::jsonb, ${at(hour)})`);
  }
  await db.execute(sql`
    insert into user_attribute (id, workspace_id, key, value_type)
    values (${attributeId}, ${workspaceId}, 'region', 'text')`);
  for (const [column, hour] of classes) {
    await db.execute(sql`
      insert into dataset_column_class (workspace_id, dataset_id, column_name, class, created_at)
      values (${workspaceId}, ${datasetId}, ${column}, 'hidden', ${at(hour)})`);
  }
  await db.execute(sql`
    insert into dataset_row_policy (id, workspace_id, dataset_id, column_name, attribute_id, operator, created_at)
    values (${uuidv7()}, ${workspaceId}, ${datasetId}, 'column_4', ${attributeId}, 'in', ${at(rowAt)})`);
  return { datasetId, versions };
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migration of the confirmed columns", { timeout: 30_000 }, () => {
  it("dates what was already marked with the version there was, only for the names of a place", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { datasetId, versions } = await seed(
      db,
      [
        ["column_1", "09:00"],
        ["column_2", "11:00"],
        ["column_3", "13:00"],
        ["column_0", "13:00"],
        ["region", "13:00"],
      ],
      "11:00",
    );

    await runMigrations(db);
    await runMigrations(db);
    const classes = await db.execute(sql`
      select column_name, confirmed_version_id as version from dataset_column_class
       where dataset_id = ${datasetId} order by column_name collate "C"`);
    expect(classes.rows).toEqual([
      { column_name: "column_0", version: null },
      // It was saved before there was any version: nobody confirmed it looking at one.
      { column_name: "column_1", version: null },
      { column_name: "column_2", version: versions[0] },
      { column_name: "column_3", version: versions[1] },
      { column_name: "region", version: null },
    ]);
    const rows = await db.execute(sql`
      select confirmed_version_id as version from dataset_row_policy where dataset_id = ${datasetId}`);
    expect(rows.rows).toEqual([{ version: versions[0] }]);

    // Deleting the dataset takes its versions and its rules away together.
    await db.execute(
      sql`update dataset set published_version_id = ${versions[1]} where id = ${datasetId}`,
    );
    await db.execute(sql`delete from dataset where id = ${datasetId}`);
    const left = await db.execute(sql`select count(*)::int as n from dataset_column_class`);
    expect(left.rows).toEqual([{ n: 0 }]);
  });
});

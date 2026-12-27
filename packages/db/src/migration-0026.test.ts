/**
 * La migración 0026 crea `file_upload_part` y llena los trozos de las subidas que ya estaban en
 * estado `stored` con sus claves anteriores (`part-NNNNNN.bin`) y sus tamaños exactos.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@mixto/core";
import { asc, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { fileUploadPart } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

interface Journal {
  entries: { idx: number; tag: string }[];
}

/** Copia de la carpeta de migraciones con solo las anteriores a la 0026 (hasta 0025_prewarm). */
function migrationsBefore0026(): string {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  mkdirSync(join(folder, "meta"));
  const journal: Journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  );
  // Las migraciones que vinieron después de la 0026 tampoco se aplican: la prueba parte de una base
  // que todavía no la tiene.
  const cut = journal.entries.findIndex((entry) => entry.tag === "0026_file_upload_sweep");
  const entries = journal.entries.slice(0, cut);
  for (const entry of entries) {
    cpSync(join(MIGRATIONS_DIR, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración 0026 sobre una base con subidas guardadas", { timeout: 30_000 }, () => {
  it("llena file_upload_part solo para las subidas stored, con sus claves y tamaños exactos", async () => {
    folder = migrationsBefore0026();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);

    const workspaceId = uuidv7();
    const connectionId = uuidv7();
    const singleId = uuidv7();
    const multiId = uuidv7();
    const exactId = uuidv7();
    const uploadingId = uuidv7();
    const partSize = 4 * 1024 * 1024;
    const hash = "a".repeat(64);

    await db.execute(sql`
      insert into workspace (id, slug, name, timezone, locale, currency, week_start)
      values (${workspaceId}, 'conv-0026', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
    await db.execute(sql`
      insert into connection (id, workspace_id, name, connector_id, settings_version, config)
      values (${connectionId}, ${workspaceId}, 'Archivos', 'files', 1, '{}'::jsonb)`);

    // 1. Subida `stored` de un solo trozo (15 bytes).
    await db.execute(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status, sha256)
      values (${singleId}, ${workspaceId}, ${connectionId}, 'uno.csv', 15, ${partSize}, 1, 'stored', ${hash})`);
    // 2. Subida `stored` de tres trozos con último trozo menor (2 * partSize + 123).
    await db.execute(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status, sha256)
      values (${multiId}, ${workspaceId}, ${connectionId}, 'tres.csv', ${2 * partSize + 123}, ${partSize}, 3, 'stored', ${hash})`);
    // 3. Subida `stored` cuyo tamaño es múltiplo exacto de `part_size`.
    await db.execute(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status, sha256)
      values (${exactId}, ${workspaceId}, ${connectionId}, 'exacto.csv', ${2 * partSize}, ${partSize}, 2, 'stored', ${hash})`);
    // 4. Subida `uploading` sin terminar: no se llena en `file_upload_part`.
    await db.execute(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status)
      values (${uploadingId}, ${workspaceId}, ${connectionId}, 'abierta.csv', 15, ${partSize}, 1, 'uploading')`);

    await runMigrations(db);

    const partsOf = (uploadId: string) =>
      db
        .select({
          partIndex: fileUploadPart.partIndex,
          storageKey: fileUploadPart.storageKey,
          sizeBytes: fileUploadPart.sizeBytes,
        })
        .from(fileUploadPart)
        .where(eq(fileUploadPart.uploadId, uploadId))
        .orderBy(asc(fileUploadPart.partIndex));

    expect(await partsOf(singleId)).toEqual([
      {
        partIndex: 0,
        storageKey: `uploads/${workspaceId}/${singleId}/part-000000.bin`,
        sizeBytes: 15,
      },
    ]);
    expect(await partsOf(multiId)).toEqual([
      {
        partIndex: 0,
        storageKey: `uploads/${workspaceId}/${multiId}/part-000000.bin`,
        sizeBytes: partSize,
      },
      {
        partIndex: 1,
        storageKey: `uploads/${workspaceId}/${multiId}/part-000001.bin`,
        sizeBytes: partSize,
      },
      {
        partIndex: 2,
        storageKey: `uploads/${workspaceId}/${multiId}/part-000002.bin`,
        sizeBytes: 123,
      },
    ]);
    expect(await partsOf(exactId)).toEqual([
      {
        partIndex: 0,
        storageKey: `uploads/${workspaceId}/${exactId}/part-000000.bin`,
        sizeBytes: partSize,
      },
      {
        partIndex: 1,
        storageKey: `uploads/${workspaceId}/${exactId}/part-000001.bin`,
        sizeBytes: partSize,
      },
    ]);
    expect(await partsOf(uploadingId)).toEqual([]);
  });
});

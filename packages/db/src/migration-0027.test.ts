/**
 * La migración 0027 agrega la marca de "en borrado" a `connection` (ADR 0056) sobre una base que
 * ya tiene conexiones, datasets, tablas y subidas: nada de lo que había cambia, y desde ahí la base
 * rechaza lo nuevo sobre una conexión marcada.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@mixto/core";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { connection } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

interface Journal {
  entries: { idx: number; tag: string }[];
}

/** Copia de la carpeta de migraciones con solo las anteriores a la 0027. */
function migrationsBefore0027(): string {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  mkdirSync(join(folder, "meta"));
  const journal: Journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  );
  const cut = journal.entries.findIndex((entry) => entry.tag === "0027_connection_deleting");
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

describe("migración 0027 sobre una base con conexiones", { timeout: 30_000 }, () => {
  it("conserva lo que había, deja las conexiones sin marca y rechaza lo nuevo sobre una marcada", async () => {
    folder = migrationsBefore0027();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);

    const workspaceId = uuidv7();
    const used = uuidv7();
    const idle = uuidv7();
    await db.execute(sql`
      insert into workspace (id, slug, name, timezone, locale, currency, week_start)
      values (${workspaceId}, 'conv-0027', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
    await db.execute(sql`
      insert into connection (id, workspace_id, name, connector_id, settings_version, config)
      values (${used}, ${workspaceId}, 'Con datos', 'files', 1, '{}'::jsonb),
             (${idle}, ${workspaceId}, 'Sin datos', 'files', 1, '{}'::jsonb)`);
    await db.execute(sql`
      insert into dataset (id, workspace_id, connection_id, name)
      values (${uuidv7()}, ${workspaceId}, ${used}, 'Uno')`);
    await db.execute(sql`
      insert into materialization (id, workspace_id, connection_id, table_name, status, load_id, load_started_at)
      values (${uuidv7()}, ${workspaceId}, ${used}, 'cifras', 'loading', ${uuidv7()}, now())`);

    await runMigrations(db);

    // Lo que había sigue ahí y ninguna conexión quedó marcada.
    const rows = await db.select().from(connection).where(eq(connection.workspaceId, workspaceId));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.deletingAt).toBeNull();
      expect(row.deletingBy).toBeNull();
      expect(row.deletionTriedAt).toBeNull();
    }
    // Sin marca, se sigue pudiendo colgar cosas de ellas.
    await db.execute(sql`
      insert into dataset (id, workspace_id, connection_id, name)
      values (${uuidv7()}, ${workspaceId}, ${used}, 'Dos')`);

    // El nombre de una conexión marcada queda libre; el de una viva sigue siendo único.
    await db.execute(sql`update connection set deleting_at = now() where id = ${idle}`);
    await db.execute(sql`
      insert into connection (id, workspace_id, name, connector_id, settings_version, config)
      values (${uuidv7()}, ${workspaceId}, 'SIN DATOS', 'files', 1, '{}'::jsonb)`);
    await expect(
      db.execute(sql`
        insert into connection (id, workspace_id, name, connector_id, settings_version, config)
        values (${uuidv7()}, ${workspaceId}, 'con datos', 'files', 1, '{}'::jsonb)`),
    ).rejects.toThrow();

    // Sobre la marcada, la base rechaza un dataset, una subida y una tabla nuevos.
    const rejected = async (statement: ReturnType<typeof sql>) => {
      const error = await db.execute(statement).then(
        () => undefined,
        (e: unknown) => e,
      );
      // Drizzle envuelve el error del controlador en `cause`.
      const cause = (error as { cause?: { constraint?: string } } | undefined)?.cause;
      expect(cause?.constraint).toBe("connection_not_deleting");
    };
    await rejected(sql`
      insert into dataset (id, workspace_id, connection_id, name)
      values (${uuidv7()}, ${workspaceId}, ${idle}, 'Tarde')`);
    await rejected(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status)
      values (${uuidv7()}, ${workspaceId}, ${idle}, 'x.csv', 1, 1, 1, 'uploading')`);
    await rejected(sql`
      insert into materialization (id, workspace_id, connection_id, table_name, status, load_id, load_started_at)
      values (${uuidv7()}, ${workspaceId}, ${idle}, 'tarde', 'loading', ${uuidv7()}, now())`);

    // Tampoco se le puede mover lo que ya existía sobre otra conexión: un dataset, una subida o
    // una tabla.
    const moved = uuidv7();
    await db.execute(sql`
      insert into file_upload (id, workspace_id, connection_id, file_name, size_bytes, part_size, part_count, status)
      values (${moved}, ${workspaceId}, ${used}, 'y.csv', 1, 1, 1, 'uploading')`);
    await rejected(sql`update dataset set connection_id = ${idle} where connection_id = ${used}`);
    await rejected(sql`update file_upload set connection_id = ${idle} where id = ${moved}`);
    await rejected(
      sql`update materialization set connection_id = ${idle} where connection_id = ${used}`,
    );
    // Y cambiar otra cosa de esas filas sigue pudiéndose.
    await db.execute(sql`update file_upload set file_name = 'z.csv' where id = ${moved}`);
    await db.execute(
      sql`update materialization set updated_at = now() where connection_id = ${used}`,
    );
    const [{ n } = { n: 0 }] = (
      await db.execute(sql`
        select (select count(*) from dataset where connection_id = ${idle})
             + (select count(*) from file_upload where connection_id = ${idle})
             + (select count(*) from materialization where connection_id = ${idle}) as n`)
    ).rows as { n: number | string }[];
    expect(Number(n)).toBe(0);
  });
});

/**
 * La migración "auditoria_por_hora_de_la_base" (ADR 0077) cambia el índice de `audit_log`
 * de (espacio, hora) a (espacio, hora, id). Se aplica sobre una base vacía y sobre una con filas
 * de auditoría, dos veces seguidas, sin tocar ninguna fila. Mientras construye el índice nuevo,
 * la lista de auditoría se puede seguir leyendo.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterEach, describe, expect, it } from "vitest";
import { listAudit } from "./audit";
import type { Database } from "./client";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import * as schema from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

const TAG = "auditoria_por_hora_de_la_base";
const OLD_INDEX = "audit_log_workspace_at_idx";
const NEW_INDEX = "audit_log_workspace_at_id_idx";

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

/**
 * Las sentencias de esta migración, en el orden en que el migrador las aplica. Se leen con su
 * mismo lector (`readMigrationFiles`) y se buscan por la fecha que la migración tiene en el diario.
 */
function statementsOfThisMigration(): string[] {
  const journal: Journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  );
  const entry = journal.entries.find((e) => e.tag.endsWith(`_${TAG}`));
  if (!entry) throw new Error(`No está la migración ${TAG} en el diario`);
  const migration = readMigrationFiles({ migrationsFolder: MIGRATIONS_DIR }).find(
    (m) => m.folderMillis === entry.when,
  );
  if (!migration) throw new Error(`No se pudo leer la migración ${TAG}`);
  return migration.sql.filter((statement) => statement.trim() !== "");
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

async function indexNames(db: Database): Promise<string[]> {
  const result = await db.execute(
    sql`select indexname from pg_indexes where tablename = 'audit_log' order by indexname`,
  );
  return (result.rows as { indexname: string }[]).map((r) => r.indexname);
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de la auditoría por hora de la base", { timeout: 30_000 }, () => {
  it("sobre una base vacía: deja el índice nuevo y se puede aplicar otra vez", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    expect(await indexNames(db)).toContain(OLD_INDEX);
    expect(await indexNames(db)).not.toContain(NEW_INDEX);

    await runMigrations(db);
    await runMigrations(db);
    const names = await indexNames(db);
    expect(names).toContain(NEW_INDEX);
    expect(names).not.toContain(OLD_INDEX);
    expect(names).toContain("audit_log_actor_idx");
  });

  it("sobre una base con filas: no cambia ninguna y la lista sigue sirviendo", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);

    const workspaceId = uuidv7();
    await db.execute(sql`
      insert into workspace (id, slug, name, timezone, locale, currency, week_start)
      values (${workspaceId}, 'conv-0029', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
    const ids = Array.from({ length: 5 }, () => uuidv7());
    for (const [i, id] of ids.entries()) {
      await db.execute(sql`
        insert into audit_log (id, workspace_id, action, entity_type, after, at)
        values (${id}, ${workspaceId}, 'workspace.updated', 'workspace',
                ${JSON.stringify({ n: i })}::jsonb, '2026-03-01 10:00:00.123456+00'::timestamptz + ${i} * interval '1 microsecond')`);
    }
    const before = (
      await db.execute(sql`select * from audit_log where workspace_id = ${workspaceId} order by id`)
    ).rows;

    await runMigrations(db);
    await runMigrations(db);

    const after = (
      await db.execute(sql`select * from audit_log where workspace_id = ${workspaceId} order by id`)
    ).rows;
    expect(after).toEqual(before);
    const names = await indexNames(db);
    expect(names).toContain(NEW_INDEX);
    expect(names).not.toContain(OLD_INDEX);
    // Por la hora de la base: la última en llegar (la de más microsegundos) sale primera.
    const { rows } = await listAudit(db, { workspaceId });
    expect(rows.map((r) => (r.after as { n: number }).n)).toEqual([4, 3, 2, 1, 0]);
  });

  it("mientras construye el índice nuevo, la lista de auditoría se puede leer", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const workspaceId = uuidv7();
    await db.execute(sql`
      insert into workspace (id, slug, name, timezone, locale, currency, week_start)
      values (${workspaceId}, 'conv-0029-lectura', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
    await db.execute(sql`
      insert into audit_log (id, workspace_id, action, entity_type)
      values (${uuidv7()}, ${workspaceId}, 'workspace.updated', 'workspace')`);

    const statements = statementsOfThisMigration();
    const creates = statements.findIndex(
      (statement) => statement.includes("CREATE INDEX") && statement.includes(NEW_INDEX),
    );
    // Sin esto la prueba pasaría sin mirar nada.
    expect(creates).toBeGreaterThanOrEqual(0);

    // Como el migrador: las sentencias de la migración, en su orden, dentro de una transacción
    // que sigue abierta. Lo que otra sesión puede hacer mientras se construye el índice depende
    // de los candados que esa transacción tiene al construirlo, y son los mismos que tiene
    // cuando la sentencia termina y la transacción todavía no confirma.
    const migrating = await db.$client.connect();
    const reader = await db.$client.connect();
    try {
      await migrating.query("begin transaction isolation level read committed");
      for (const statement of statements.slice(0, creates + 1)) {
        await migrating.query(statement);
        // Otra sesión lee la lista. El plazo solo acota la falla: sin un candado en contra no
        // hay espera, así que pasar no depende de cuánto tarde nada. Con el índice viejo quitado
        // antes de construir el nuevo, la lectura quedaba esperando (55P03).
        await reader.query("begin");
        try {
          await reader.query("set local lock_timeout = '1s'");
          const { rows } = await listAudit(drizzle(reader, { schema }), { workspaceId });
          expect(rows).toHaveLength(1);
        } finally {
          await reader.query("rollback");
        }
      }
    } finally {
      await migrating.query("rollback").catch(() => {});
      migrating.release();
      reader.release();
    }
    // Nada de lo anterior quedó: la base sigue antes de la migración, y aplicarla la deja bien.
    expect(await indexNames(db)).toContain(OLD_INDEX);
    await runMigrations(db);
    const names = await indexNames(db);
    expect(names).toContain(NEW_INDEX);
    expect(names).not.toContain(OLD_INDEX);
  });
});

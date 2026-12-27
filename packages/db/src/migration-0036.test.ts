/**
 * La migración "session_identified_at" (ADR 0117): la sesión gana `identified_at`, la hora
 * (de la base) en que esa sesión volvió a identificarse. Nula quiere decir "nunca": las sesiones
 * abiertas antes de la migración siguen valiendo para entrar, pero tienen que volver a
 * identificarse para ver y cerrar sesiones. Se aplica sobre una base escrita como la escribe main,
 * dos veces seguidas, y una instancia vieja que sigue escribiendo sesiones con la forma de antes no
 * pone ni borra la marca.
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

const TAG = "session_identified_at";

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

async function identifiedAtColumn(
  db: Database,
): Promise<{ is_nullable: string; column_default: string | null } | undefined> {
  const result = await db.execute(sql`
    select is_nullable, column_default from information_schema.columns
    where table_name = 'session' and column_name = 'identified_at'`);
  return (result.rows as { is_nullable: string; column_default: string | null }[])[0];
}

/** Una persona con una sesión abierta, escrita como la escribe main (sin la columna nueva). */
async function seed(db: Database) {
  const userId = uuidv7();
  const sessionId = uuidv7();
  const token = `token-${sessionId}`;
  await db.execute(sql`
    insert into "user" (id, name, email, email_verified)
    values (${userId}, 'Abierta', ${`abierta-${userId}@ejemplo.test`}, true)`);
  await db.execute(sql`
    insert into session (id, user_id, token, expires_at, ip_address, user_agent)
    values (${sessionId}, ${userId}, ${token}, now() + interval '7 days', '192.0.2.10', 'Navegador de prueba')`);
  return { userId, sessionId, token };
}

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de la marca de volver a identificarse", { timeout: 30_000 }, () => {
  it("sobre una base vacía: agrega la columna nula y sin valor por omisión, y se puede aplicar otra vez", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    expect(await identifiedAtColumn(db)).toBeUndefined();

    await runMigrations(db);
    await runMigrations(db);
    // Sin valor por omisión: una sesión nueva nace sin marca. Si naciera con la hora de su
    // creación, entrar contaría como volver a identificarse (ADR 0117, punto 2).
    expect(await identifiedAtColumn(db)).toEqual({ is_nullable: "YES", column_default: null });
  });

  it("las sesiones abiertas antes quedan sin marca, con todo lo demás igual", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const { sessionId, token } = await seed(db);
    const before = await db.execute(sql`
      select token, expires_at, ip_address, user_agent, created_at, updated_at
      from session where id = ${sessionId}`);

    await runMigrations(db);
    await runMigrations(db);

    const after = await db.execute(sql`
      select token, expires_at, ip_address, user_agent, created_at, updated_at, identified_at
      from session where id = ${sessionId}`);
    expect(after.rows[0]).toEqual({ ...before.rows[0], identified_at: null });
    expect(after.rows[0]).toMatchObject({ token });
  });

  it("una instancia vieja escribe sesiones sin la columna: nacen sin marca, y renovarlas no borra la que había", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    const marked = await seed(db);
    await runMigrations(db);
    await db.execute(sql`
      update session set identified_at = now() where id = ${marked.sessionId}`);

    // Lo que hace la instancia vieja después de la migración: entrar (una sesión nueva) y
    // renovar una abierta, nombrando solo las columnas que conoce.
    const fresh = await seed(db);
    await db.execute(sql`
      update session set expires_at = now() + interval '7 days', updated_at = now()
      where token = ${marked.token}`);

    const rows = await db.execute(sql`
      select id, identified_at is not null as marked from session
      where id in (${marked.sessionId}, ${fresh.sessionId})`);
    const byId = new Map(
      (rows.rows as { id: string; marked: boolean }[]).map((row) => [row.id, row.marked]),
    );
    expect(byId.get(fresh.sessionId)).toBe(false);
    expect(byId.get(marked.sessionId)).toBe(true);
  });
});

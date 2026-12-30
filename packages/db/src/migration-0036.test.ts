/**
 * The migration "session_identified_at" (ADR 0117): the session gains `identified_at`, the
 * (database) time when that session identified itself again. Null means "never": the sessions open
 * before the migration are still valid to enter, but they have to identify again to see and close
 * sessions. It is applied on a database written as main writes it, twice in a row, and an old
 * instance that keeps writing sessions in the previous shape neither sets nor erases the mark.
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

async function identifiedAtColumn(
  db: Database,
): Promise<{ is_nullable: string; column_default: string | null } | undefined> {
  const result = await db.execute(sql`
    select is_nullable, column_default from information_schema.columns
    where table_name = 'session' and column_name = 'identified_at'`);
  return (result.rows as { is_nullable: string; column_default: string | null }[])[0];
}

/** A person with an open session, written as main writes it (without the new column). */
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
    // Without a default value: a new session is born without a mark. If it were born with its
    // creation time, signing in would count as identifying again (ADR 0117, point 2).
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

    // What the old instance does after the migration: signing in (a new session) and renewing an
    // open one, naming only the columns it knows.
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

/**
 * Migration 0005 demands the email in lower case. A database that already has emails with upper
 * case has to be able to update: they are first turned into lower case and then the rule is set.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@mixto/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { createTestDatabase, type TestDatabase } from "./test-database";

interface Journal {
  entries: { idx: number; tag: string }[];
}

/** A copy of the migrations folder with only those before 0005. */
function migrationsBefore0005(): string {
  const folder = mkdtempSync(join(tmpdir(), "mixto-migrations-"));
  mkdirSync(join(folder, "meta"));
  const journal: Journal = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  );
  const entries = journal.entries.filter((entry) => entry.idx < 5);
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

async function databaseBefore0005() {
  folder = migrationsBefore0005();
  t = await createTestDatabase({ migrate: false });
  await runMigrations(t.db, folder);
  return t.db;
}

const insertUser = (email: string) =>
  sql`insert into "user" (id, name, email) values (${uuidv7()}, 'Persona de prueba', ${email})`;

// Each test creates its database, applies the migrations in two batches and deletes it: with the
// machine loaded it passes the 5 s of the others, without anything being hung.
describe("migración 0005 sobre una base con datos", { timeout: 30_000 }, () => {
  it("pasa a minúsculas los correos que ya estaban guardados", async () => {
    const db = await databaseBefore0005();
    const workspaceId = uuidv7();
    await db.execute(insertUser("Ana.Prueba@Example.Test"));
    await db.execute(insertUser("ya-en-minusculas@example.test"));
    await db.execute(sql`
      insert into workspace (id, slug, name, timezone, locale, currency, week_start)
      values (${workspaceId}, 'prueba', 'Prueba', 'Etc/UTC', 'es', 'XXX', 1)`);
    await db.execute(sql`
      insert into invitation (id, workspace_id, email, role, token_hash, expires_at)
      values (${uuidv7()}, ${workspaceId}, 'Invitada@Example.Test', 'viewer', 'h', now())`);

    await runMigrations(db);

    const users = await db.execute<{ email: string }>(sql`select email from "user"`);
    expect(users.rows.map((row) => row.email).sort()).toEqual([
      "ana.prueba@example.test",
      "ya-en-minusculas@example.test",
    ]);
    const invitations = await db.execute<{ email: string }>(sql`select email from invitation`);
    expect(invitations.rows.map((row) => row.email)).toEqual(["invitada@example.test"]);
    await expect(db.execute(insertUser("Otra@Example.Test"))).rejects.toMatchObject({
      cause: { constraint: "user_email_lowercase_check" },
    });
  });

  it("si dos cuentas solo difieren en mayúsculas, se detiene sin tocar nada", async () => {
    const db = await databaseBefore0005();
    await db.execute(insertUser("Repetida@Example.Test"));
    await db.execute(insertUser("repetida@example.test"));

    await expect(runMigrations(db)).rejects.toMatchObject({
      cause: { constraint: "user_email_unique" },
    });
    // It is sorted here and not in the query: the order of upper and lower case depends on how each
    // database is configured.
    const users = await db.execute<{ email: string }>(sql`select email from "user"`);
    expect(users.rows.map((row) => row.email).sort()).toEqual([
      "Repetida@Example.Test",
      "repetida@example.test",
    ]);
    const tables = await db.execute(
      sql`select 1 from information_schema.tables where table_name = 'auth_throttle'`,
    );
    expect(tables.rows).toHaveLength(0);
  });
});

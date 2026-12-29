/**
 * The migration "workspace_zone_names" (ADR 0232): a whole-hour offset saved as a workspace's zone
 * becomes the `Etc/GMT` name that says the same time. The other offsets and the names stay as they
 * are. It is applied on a database written as main writes it.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7, zoneClock } from "@mixto/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, runMigrations } from "./migrate";
import { createTestDatabase, type TestDatabase } from "./test-database";

const TAG = "workspace_zone_names";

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

/** What was saved and what is left after migrating. */
const CASES: [string, string][] = [
  ["+00:00", "Etc/UTC"],
  ["-00", "Etc/UTC"],
  ["+05", "Etc/GMT-5"],
  ["+0900", "Etc/GMT-9"],
  ["+14:00", "Etc/GMT-14"],
  ["-03:00", "Etc/GMT+3"],
  ["−12:00", "Etc/GMT+12"],
  // Without a name that says the same: they stay.
  ["+05:30", "+05:30"],
  ["-13:00", "-13:00"],
  ["+15:00", "+15:00"],
  ["America/Santiago", "America/Santiago"],
  ["Etc/GMT+3", "Etc/GMT+3"],
  ["UTC", "UTC"],
];

let t: TestDatabase | undefined;
let folder: string | undefined;

afterEach(async () => {
  await t?.drop();
  if (folder) rmSync(folder, { recursive: true, force: true });
  t = undefined;
  folder = undefined;
});

describe("migración de las zonas escritas como desfase", { timeout: 30_000 }, () => {
  it("cambia las de horas enteras por el nombre que dice la misma hora y deja las demás", async () => {
    folder = migrationsBefore();
    t = await createTestDatabase({ migrate: false });
    const db = t.db;
    await runMigrations(db, folder);
    for (const [index, [stored]] of CASES.entries()) {
      await db.execute(sql`
        insert into workspace (id, name, slug, timezone, locale, currency, week_start)
        values (${uuidv7()}, 'Espacio', ${`espacio-${index}`}, ${stored}, 'es', 'XTS', 1)`);
    }

    await runMigrations(db);

    const result = await db.execute(sql`select slug, timezone from workspace`);
    const after = new Map(
      (result.rows as { slug: string; timezone: string }[]).map((r) => [r.slug, r.timezone]),
    );
    const now = Date.parse("2031-06-01T12:00:00Z");
    for (const [index, [stored, expected]] of CASES.entries()) {
      const zone = after.get(`espacio-${index}`);
      expect([stored, zone]).toEqual([stored, expected]);
      // The time the app reads does not change.
      expect(zoneClock(expected).at(now).offset).toBe(zoneClock(stored).at(now).offset);
      // Postgres reads the name the same as the app.
      if (zone !== stored) {
        const read = await db.execute(
          sql`select extract(epoch from (timestamptz '2031-06-01T12:00:00Z' at time zone ${zone}) - (timestamptz '2031-06-01T12:00:00Z' at time zone 'UTC'))::int as seconds`,
        );
        const [row] = read.rows as { seconds: number }[];
        expect([stored, (row?.seconds ?? Number.NaN) * 1000]).toEqual([
          stored,
          zoneClock(stored).at(now).offset,
        ]);
      }
    }
  });
});

import { randomBytes } from "node:crypto";
import { createLogger, createSecretBox, type SecretBox, secretKeyringFrom } from "@mixto/core";
import { appSetting, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tick } from "../jobs/builtin";
import { ensureKeyCheck, KEY_CHECK_CONTEXT, KEY_CHECK_SETTING, readKeyCheck } from "./key-check";

// Keys made up for the test, different on each run.
const key = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const ORIGINAL = key("k1");
const OTHER = key("k1");
const NEXT = key("k2");
const box = (current: string, readOnly?: string): SecretBox =>
  createSecretBox({ keyring: secretKeyringFrom(current, readOnly), purpose: "stored-secrets" });

let test: TestDatabase;
let db: Database;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.db;
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await db.delete(appSetting);
  await db.execute(sql`truncate job, job_run cascade`);
});

async function stored(): Promise<unknown> {
  const rows = await db.select().from(appSetting).where(eq(appSetting.key, KEY_CHECK_SETTING));
  return rows[0]?.value;
}

describe("comprobación de la llave maestra", () => {
  it("una instalación nueva no la tiene hasta la primera llamada, que la crea", async () => {
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("missing");
    expect(await ensureKeyCheck(db, box(ORIGINAL))).toBe("ok");
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("ok");
    // What is saved is a sealed text, not the known text.
    const value = await stored();
    expect(typeof value).toBe("string");
    expect(String(value)).toMatch(/^mxs1\.k1\./);
  });

  it("con otra llave no abre, y no se pisa: eso es lo que avisa", async () => {
    await ensureKeyCheck(db, box(ORIGINAL));
    const before = await stored();
    expect(await readKeyCheck(db, box(OTHER))).toBe("mismatch");
    expect(await ensureKeyCheck(db, box(OTHER))).toBe("mismatch");
    expect(await stored()).toEqual(before);
    // With the key back, it opens again.
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("ok");
  });

  it("al rotar la llave, se vuelve a sellar con la nueva y sigue abriendo sin la vieja", async () => {
    await ensureKeyCheck(db, box(ORIGINAL));
    // The new one seals and the old one only opens.
    expect(await ensureKeyCheck(db, box(NEXT, ORIGINAL))).toBe("ok");
    expect(String(await stored())).toMatch(/^mxs1\.k2\./);
    // The old one can now be removed.
    expect(await readKeyCheck(db, box(NEXT))).toBe("ok");
  });

  it("dos instancias a la vez dejan una sola, y ambas la abren", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ensureKeyCheck(db, box(ORIGINAL))),
    );
    expect(results).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(await db.select().from(appSetting)).toHaveLength(1);
  });

  it("un valor que no es un texto sellado cuenta como que no abre", async () => {
    await db.insert(appSetting).values({ key: KEY_CHECK_SETTING, value: { cualquier: "cosa" } });
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("mismatch");
    await db
      .update(appSetting)
      .set({ value: "mxs1.k1.no-es.valido" })
      .where(eq(appSetting.key, KEY_CHECK_SETTING));
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("mismatch");
  });

  it("lo sellado para la comprobación no abre en otro contexto", async () => {
    await ensureKeyCheck(db, box(ORIGINAL));
    const sealed = String(await stored());
    await expect(box(ORIGINAL).open(sealed, `${KEY_CHECK_CONTEXT}/otro`)).rejects.toThrow();
  });

  it("la llamada al punto de entrada la crea, y avisa en el registro si no abre", async () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line) });
    await tick(db, { secretBox: box(ORIGINAL), logger });
    expect(await readKeyCheck(db, box(ORIGINAL))).toBe("ok");
    expect(lines.some((line) => line.includes("secrets.key_mismatch"))).toBe(false);

    const result = await tick(db, { secretBox: box(OTHER), logger });
    // The tasks go on: the warning does not stop them.
    expect(result.failed).toBe(0);
    expect(lines.some((line) => line.includes("secrets.key_mismatch"))).toBe(true);
    // The warning does not carry the key or what was sealed.
    const sealed = String(await stored());
    for (const secret of [ORIGINAL, OTHER, sealed]) {
      expect(lines.join("\n")).not.toContain(secret.slice(secret.indexOf(":") + 1));
    }
  });
});

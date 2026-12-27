import { randomBytes } from "node:crypto";
import { createLogger, createSecretBox, secretKeyringFrom } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createPostgresCache } from "@mixto/platform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkHealth } from "./health";
import { handleTick } from "./tick";

const quiet = createLogger({ sink: () => {} });
const SECRET = "secreto-de-tareas-inventado-para-pruebas";
// Llaves inventadas, distintas en cada corrida.
const box = () =>
  createSecretBox({
    keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
    purpose: "stored-secrets",
  });

describe("estado de la instalación", () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test.drop();
  });

  it("una instalación nueva atiende, sin comprobación de llave ni latido todavía", async () => {
    const report = await checkHealth({ db: test.db, secretBox: box(), logger: quiet });
    expect(report).toEqual({
      status: "ok",
      database: "ok",
      masterKey: "missing",
      heartbeat: { lastSucceededAt: null },
    });
  });

  it("tras la primera llamada al punto de entrada, la llave abre y hay latido", async () => {
    const secretBox = box();
    const tick = await handleTick(`Bearer ${SECRET}`, {
      db: test.db,
      cache: createPostgresCache(test.db),
      secretBox,
      secret: SECRET,
      logger: quiet,
    });
    expect(tick).toMatchObject({ status: 200, result: { failed: 0 } });
    const report = await checkHealth({ db: test.db, secretBox, logger: quiet });
    expect(report.status).toBe("ok");
    expect(report.masterKey).toBe("ok");
    expect(report.heartbeat.lastSucceededAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Otra llave (una restauración con la llave equivocada): la instancia no atiende.
    const lines: string[] = [];
    const wrong = await checkHealth({
      db: test.db,
      secretBox: box(),
      logger: createLogger({ sink: (line) => lines.push(line) }),
    });
    expect(wrong).toMatchObject({ status: "unavailable", database: "ok", masterKey: "mismatch" });
    expect(lines.join("\n")).toContain("secrets.key_mismatch");
  });

  it("si la base no responde, no atiende y no dice más", async () => {
    // Un puerto donde no escucha nadie.
    const db = createDatabase("postgres://nadie:nada@127.0.0.1:9/ninguna");
    try {
      const report = await checkHealth({ db, secretBox: box(), logger: quiet });
      expect(report).toEqual({
        status: "unavailable",
        database: "unreachable",
        masterKey: "unknown",
        heartbeat: { lastSucceededAt: null },
      });
    } finally {
      await closeDatabase(db);
    }
  });
});

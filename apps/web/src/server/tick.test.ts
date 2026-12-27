import { createLogger } from "@mixto/core";
import { job, jobRun } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { createPostgresCache } from "@mixto/platform";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleTick, isTickAuthorized } from "./tick";

const SECRET = "secreto-de-tareas-inventado-para-pruebas";
const quiet = createLogger({ sink: () => {} });

describe("secreto del punto de entrada de tareas", () => {
  it("solo acepta el secreto exacto como Bearer", () => {
    expect(isTickAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true);
    for (const header of [
      null,
      "",
      SECRET,
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.slice(0, -1)}`,
      `bearer ${SECRET}`,
      `Basic ${SECRET}`,
      "Bearer ",
    ]) {
      expect(isTickAuthorized(header, SECRET), String(header)).toBe(false);
    }
  });
});

describe("llamada al punto de entrada", () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test.drop();
  });

  const deps = () => ({
    db: test.db,
    cache: createPostgresCache(test.db),
    secret: SECRET,
    logger: quiet,
  });

  it("sin el secreto responde 401 y no corre nada", async () => {
    expect(await handleTick("Bearer otro", deps())).toEqual({ status: 401 });
    expect(await test.db.select().from(job)).toEqual([]);
  });

  it("con el secreto corre el latido y deja su corrida", async () => {
    // La hora la pone la prueba, a un instante del cambio de minuto: con la de la base, dos llamadas
    // seguidas podían caer en minutos distintos.
    const callAt = (time: string) =>
      handleTick(`Bearer ${SECRET}`, { ...deps(), now: new Date(`2026-03-10T10:${time}Z`) });
    const heartbeats = () =>
      test.db
        .select({ status: jobRun.status })
        .from(jobRun)
        .innerJoin(job, eq(job.id, jobRun.jobId))
        .where(eq(job.kind, "heartbeat"));

    expect(await callAt("20:59.800")).toMatchObject({
      status: 200,
      result: { started: 2, failed: 0 },
    });
    expect(await heartbeats()).toEqual([{ status: "succeeded" }]);
    // Una segunda llamada en el mismo minuto no deja otra corrida.
    expect(await callAt("20:59.900")).toMatchObject({ status: 200, result: { started: 0 } });
    // En el minuto siguiente el latido vuelve a correr.
    expect(await callAt("21:00.100")).toMatchObject({ status: 200, result: { started: 1 } });
    expect(await heartbeats()).toEqual([{ status: "succeeded" }, { status: "succeeded" }]);
  });
});

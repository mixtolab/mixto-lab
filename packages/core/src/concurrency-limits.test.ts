import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { concurrencyLimitsOf, defaultPoolMaxPerSpace } from "./concurrency-limits";
import { loadConfig } from "./config";
import { isAppError } from "./errors";

/** The minimum the configuration asks for, with made-up values. */
const BASE = {
  DATABASE_URL: "postgres://mixto:clave@localhost:5432/mixto",
  APP_URL: "https://bi.ejemplo.test",
  AUTH_SECRET: "a".repeat(48),
  TICK_SECRET: "b".repeat(48),
  MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DRIVER: "disk",
  FILES_DIR: "/var/lib/mixto/archivos",
};

const limits = (extra: Record<string, string> = {}) =>
  concurrencyLimitsOf(loadConfig({ ...BASE, ...extra }));

describe("los topes por persona y los del almacén de lectura", () => {
  it("sin variables, los valores de fábrica", () => {
    expect(limits()).toEqual({
      maxPerPerson: 6,
      queuePerPerson: 8,
      jobsPerPerson: 20,
      materializationPoolMax: 10,
      materializationPoolMaxPerSpace: 5,
    });
  });

  it("el tope del almacén, sin valor, es el del pool de la base; el de un espacio, su mitad hacia arriba", () => {
    for (const [pool, perSpace] of [
      [1, 1],
      [2, 1],
      [3, 2],
      [10, 5],
      [11, 6],
    ] as const) {
      expect(defaultPoolMaxPerSpace(pool)).toBe(perSpace);
      expect(limits({ DATABASE_POOL_MAX: String(pool) })).toMatchObject({
        materializationPoolMax: pool,
        materializationPoolMaxPerSpace: perSpace,
      });
    }
  });

  it("el tope propio del almacén manda sobre el del pool, y el de un espacio no pasa del total", () => {
    expect(
      limits({
        DATABASE_POOL_MAX: "10",
        MATERIALIZATION_POOL_MAX: "4",
        MATERIALIZATION_POOL_MAX_PER_SPACE: "3",
      }),
    ).toMatchObject({ materializationPoolMax: 4, materializationPoolMaxPerSpace: 3 });
    // A per-workspace cap larger than the total is not an error: the smaller rules.
    expect(
      limits({ MATERIALIZATION_POOL_MAX: "4", MATERIALIZATION_POOL_MAX_PER_SPACE: "50" }),
    ).toMatchObject({ materializationPoolMax: 4, materializationPoolMaxPerSpace: 4 });
  });

  it("valores propios y sensatos se leen tal cual", () => {
    expect(
      limits({
        QUERY_MAX_PER_PERSON: "3",
        QUERY_QUEUE_PER_PERSON: "2",
        QUERY_JOBS_PER_PERSON: "5",
      }),
    ).toMatchObject({ maxPerPerson: 3, queuePerPerson: 2, jobsPerPerson: 5 });
  });

  it("una variable vacía cuenta como ausente", () => {
    expect(limits({ QUERY_MAX_PER_PERSON: "  ", QUERY_JOBS_PER_PERSON: "" })).toMatchObject({
      maxPerPerson: 6,
      jobsPerPerson: 20,
    });
  });

  it.each([
    ["QUERY_MAX_PER_PERSON", "0"],
    ["QUERY_MAX_PER_PERSON", "-3"],
    ["QUERY_MAX_PER_PERSON", "muchas"],
    ["QUERY_MAX_PER_PERSON", "2.5"],
    ["QUERY_QUEUE_PER_PERSON", "0"],
    ["QUERY_JOBS_PER_PERSON", "0"],
    ["MATERIALIZATION_POOL_MAX", "0"],
    ["MATERIALIZATION_POOL_MAX", "abc"],
    ["MATERIALIZATION_POOL_MAX_PER_SPACE", "-1"],
  ])("%s=%s detiene el arranque y dice cuál variable es", (variable, value) => {
    let error: unknown;
    try {
      limits({ [variable]: value });
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error) && error.code).toBe("config_invalid");
    expect(isAppError(error) && error.message).toContain(variable);
  });

  it("junta todos los problemas en un solo aviso", () => {
    let error: unknown;
    try {
      limits({ QUERY_MAX_PER_PERSON: "0", QUERY_JOBS_PER_PERSON: "x" });
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error) && error.message).toContain("QUERY_MAX_PER_PERSON");
    expect(isAppError(error) && error.message).toContain("QUERY_JOBS_PER_PERSON");
  });
});

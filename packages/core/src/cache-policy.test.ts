/** Política de caché (tarea 10 de F1, ADR 0041): la forma, las columnas y qué política rige. */
import { describe, expect, it } from "vitest";
import {
  CACHE_DURATION_MAX_SECONDS,
  type CachePolicy,
  cachePolicyFromColumns,
  cachePolicyToColumns,
  cacheTimeMinutes,
  installationCachePolicy,
  NO_CACHE,
  parseCachePolicy,
  resolveCachePolicy,
} from "./cache-policy";
import { isAppError } from "./errors";

function rejects(raw: unknown): Record<string, unknown> {
  try {
    parseCachePolicy(raw);
  } catch (error) {
    if (isAppError(error)) return error.details;
    throw error;
  }
  throw new Error("se esperaba un rechazo");
}

describe("parseCachePolicy", () => {
  it("acepta las cuatro políticas", () => {
    expect(parseCachePolicy({ kind: "none" })).toEqual({ kind: "none" });
    expect(parseCachePolicy({ kind: "manual" })).toEqual({ kind: "manual" });
    expect(parseCachePolicy({ kind: "duration", seconds: 300 })).toEqual({
      kind: "duration",
      seconds: 300,
    });
    expect(parseCachePolicy({ kind: "daily_at", time: "06:30" })).toEqual({
      kind: "daily_at",
      time: "06:30",
    });
  });

  it("rechaza lo que no es una política, con el campo del problema", () => {
    expect(rejects(null)).toMatchObject({ reason: "invalid_cache_policy", field: "policy" });
    expect(rejects([])).toMatchObject({ field: "policy" });
    expect(rejects({ kind: "siempre" })).toMatchObject({ field: "kind" });
    expect(rejects({ kind: "duration" })).toMatchObject({ field: "seconds" });
    expect(rejects({ kind: "duration", seconds: 0 })).toMatchObject({ field: "seconds" });
    expect(rejects({ kind: "duration", seconds: 1.5 })).toMatchObject({ field: "seconds" });
    expect(rejects({ kind: "duration", seconds: CACHE_DURATION_MAX_SECONDS + 1 })).toMatchObject({
      field: "seconds",
    });
    expect(rejects({ kind: "duration", seconds: "60" })).toMatchObject({ field: "seconds" });
    expect(rejects({ kind: "daily_at" })).toMatchObject({ field: "time" });
    for (const time of ["24:00", "6:30", "06:60", "06:30:00", "mañana", ""]) {
      expect(rejects({ kind: "daily_at", time })).toMatchObject({ field: "time" });
    }
  });

  it("rechaza un dato que no es de su tipo", () => {
    expect(rejects({ kind: "none", seconds: 5 })).toMatchObject({ field: "seconds" });
    expect(rejects({ kind: "manual", time: "06:00" })).toMatchObject({ field: "time" });
    expect(rejects({ kind: "duration", seconds: 5, time: "06:00" })).toMatchObject({
      field: "time",
    });
  });
});

describe("columnas", () => {
  const every: (CachePolicy | null)[] = [
    null,
    { kind: "none" },
    { kind: "manual" },
    { kind: "duration", seconds: 90 },
    { kind: "daily_at", time: "23:59" },
  ];

  it("ida y vuelta de cada política", () => {
    for (const policy of every) {
      expect(cachePolicyFromColumns(cachePolicyToColumns(policy))).toEqual(policy);
    }
  });

  it("una política sin sus datos, o con un tipo que no existe, es 'sin política propia'", () => {
    expect(
      cachePolicyFromColumns({ cachePolicy: "duration", cacheSeconds: null, cacheDailyAt: null }),
    ).toBeNull();
    expect(
      cachePolicyFromColumns({ cachePolicy: "otra", cacheSeconds: null, cacheDailyAt: null }),
    ).toBeNull();
  });

  it("las horas se cuentan en minutos desde la medianoche", () => {
    expect(cacheTimeMinutes("00:00")).toBe(0);
    expect(cacheTimeMinutes("06:30")).toBe(390);
    expect(cacheTimeMinutes("23:59")).toBe(1439);
    expect(() => cacheTimeMinutes("25:00")).toThrow();
  });
});

describe("la política que rige", () => {
  const installation = installationCachePolicy(0);

  it("sin configurar nada, no hay caché", () => {
    expect(installation).toEqual(NO_CACHE);
    expect(resolveCachePolicy({ dataset: null, connection: null, installation })).toEqual({
      policy: NO_CACHE,
      source: "installation",
    });
  });

  it("manda el dataset, después la conexión, después la instalación", () => {
    const dataset: CachePolicy = { kind: "manual" };
    const connection: CachePolicy = { kind: "duration", seconds: 60 };
    const wide = installationCachePolicy(3600);
    expect(wide).toEqual({ kind: "duration", seconds: 3600 });
    expect(resolveCachePolicy({ dataset, connection, installation: wide })).toEqual({
      policy: dataset,
      source: "dataset",
    });
    expect(resolveCachePolicy({ dataset: null, connection, installation: wide })).toEqual({
      policy: connection,
      source: "connection",
    });
    expect(resolveCachePolicy({ dataset: null, connection: null, installation: wide })).toEqual({
      policy: wide,
      source: "installation",
    });
  });

  it("un dataset 'sin caché' gana sobre una conexión con caché", () => {
    expect(
      resolveCachePolicy({
        dataset: { kind: "none" },
        connection: { kind: "duration", seconds: 60 },
        installation,
      }).policy,
    ).toEqual(NO_CACHE);
  });
});

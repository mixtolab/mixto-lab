/**
 * `REDIS_URL` with `redis://` and `PLAINTEXT_NETWORKS` (ADR 0131 over 0120): the Redis cache only
 * talks unencrypted with the machine itself or with what the installation declares, just like the
 * S3 store. It is decided by the text of the address, without resolving names, and the message
 * never brings the password.
 */
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { AppError } from "./errors";

const KEY = "clave-redis-inventada-7731";

const server = {
  DATABASE_URL: "postgres://app:app@localhost:5432/app",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  FILES_DRIVER: "disk",
  FILES_DIR: "/data/files",
  CACHE_DRIVER: "redis",
};

const serverless = {
  DATABASE_URL: "postgres://app:app@db.example.test:5432/app?sslmode=verify-full",
  APP_URL: "https://bi.example.test",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  RUN_MODE: "serverless",
  // Without the address header, serverless does not start (ADR 0133). A made-up name.
  CLIENT_IP_HEADER: "x-direccion-inventada",
  FILES_DRIVER: "s3",
  S3_ENDPOINT: "https://archivos.example.test",
  S3_REGION: "region-1",
  S3_BUCKET: "mixto",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "clave-s3-inventada-7731",
  CACHE_DRIVER: "redis",
};

const MODES = [
  ["modo servidor", server],
  ["modo serverless", serverless],
] as const;

/** What `loadConfig` throws, or `undefined` if it starts. */
function failureOf(env: Record<string, string>): AppError | undefined {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const failure = error as AppError;
    expect(failure.code).toBe("config_invalid");
    return failure;
  }
  return undefined;
}

function problemsOf(env: Record<string, string>) {
  return (failureOf(env)?.details.problems ?? []) as { variable: string; problem: string }[];
}

describe.each(MODES)("REDIS_URL con redis:// (%s)", (_name, base) => {
  it("la reproducción: hacia otra máquina no arranca, y dice qué hacer", () => {
    const REDIS_URL = `redis://:${KEY}@redis.otra-maquina.ejemplo.test:6379`;
    const problems = problemsOf({ ...base, REDIS_URL });
    expect(problems.map((p) => p.variable)).toEqual(["REDIS_URL"]);
    expect(problems[0]?.problem).toContain("rediss://");
    expect(problems[0]?.problem).toContain("PLAINTEXT_NETWORKS");
    expect(problems[0]?.problem).toContain("redis.otra-maquina.ejemplo.test");
  });

  it("otros destinos sin declarar tampoco arrancan: nombre suelto, IP privada, IPv6 y otro loopback", () => {
    for (const host of ["redis", "10.0.0.5", "[fd00::5]", "127.0.0.2", "localhost.ejemplo.test"]) {
      const problems = problemsOf({ ...base, REDIS_URL: `redis://:${KEY}@${host}:6379/2` });
      expect(
        problems.map((p) => p.variable),
        host,
      ).toEqual(["REDIS_URL"]);
    }
  });

  it("el mensaje no trae la clave ni la dirección entera", () => {
    const REDIS_URL = `redis://usuario:${KEY}@redis.otra-maquina.ejemplo.test:6379/3`;
    const failure = failureOf({ ...base, REDIS_URL });
    expect(failure).toBeDefined();
    const written = `${failure?.message ?? ""}${JSON.stringify(failure?.details ?? {})}`;
    expect(written).toContain("REDIS_URL");
    expect(written).not.toContain(KEY);
    expect(written).not.toContain(REDIS_URL);
    expect(written).not.toContain("usuario");
  });

  it("hacia la propia máquina arranca, sin declarar nada", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "LOCALHOST"]) {
      const REDIS_URL = `redis://:${KEY}@${host}:6379`;
      expect(loadConfig({ ...base, REDIS_URL }).REDIS_URL, host).toBe(REDIS_URL);
    }
  });

  it("hacia una red declarada arranca: por nombre (con sus subdominios) y por rango", () => {
    const byName = { ...base, PLAINTEXT_NETWORKS: "redis,cache.interno" };
    for (const host of ["redis", "REDIS", "r1.cache.interno"]) {
      const REDIS_URL = `redis://:${KEY}@${host}:6379`;
      expect(loadConfig({ ...byName, REDIS_URL }).REDIS_URL, host).toBe(REDIS_URL);
    }
    const byRange = { ...base, PLAINTEXT_NETWORKS: "10.0.0.0/8,fd00::/8" };
    for (const host of ["10.1.2.3", "[fd00::5]"]) {
      const REDIS_URL = `redis://:${KEY}@${host}:6379`;
      expect(loadConfig({ ...byRange, REDIS_URL }).REDIS_URL, host).toBe(REDIS_URL);
    }
  });

  it("declarar otra red no abre esta: el nombre solo calza en el borde de una etiqueta y la IP solo con rangos", () => {
    const declared = { ...base, PLAINTEXT_NETWORKS: "redis,10.0.0.0/8" };
    for (const host of ["malredis", "redis.otro.test", "192.168.1.5", "11.0.0.1"]) {
      const problems = problemsOf({ ...declared, REDIS_URL: `redis://:${KEY}@${host}:6379` });
      expect(
        problems.map((p) => p.variable),
        host,
      ).toEqual(["REDIS_URL"]);
    }
  });

  it("con rediss:// arranca hacia cualquier servidor, declarado o no", () => {
    for (const host of ["redis.otra-maquina.ejemplo.test", "10.0.0.5", "localhost"]) {
      const REDIS_URL = `rediss://:${KEY}@${host}:6380`;
      expect(loadConfig({ ...base, REDIS_URL }).REDIS_URL, host).toBe(REDIS_URL);
    }
  });

  it("una dirección mal escrita da solo el problema de su forma, no el del cifrado", () => {
    const problems = problemsOf({ ...base, REDIS_URL: `redis://:${KEY}@otra.ejemplo.test:99999` });
    expect(problems).toHaveLength(1);
    expect(problems[0]?.problem).toContain("must be a redis:// or rediss:// address");
  });
});

describe("REDIS_URL con otra caché", () => {
  it("si la caché no es Redis, la dirección no se usa y no detiene el arranque", () => {
    const REDIS_URL = `redis://:${KEY}@redis.otra-maquina.ejemplo.test:6379`;
    expect(loadConfig({ ...server, CACHE_DRIVER: "postgres", REDIS_URL }).CACHE_DRIVER).toBe(
      "postgres",
    );
  });
});

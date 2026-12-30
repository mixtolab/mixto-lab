/**
 * The deployment files (`deploy/`) give variables to the app. If the configuration changes and
 * those files do not, the installed app would not start: these tests catch it earlier.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configSchema, loadConfig } from "@mixto/core";
import { databaseTransportProblems } from "@mixto/db";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

// Made-up values for what the compose takes from .env.
const SAMPLE: Record<string, string> = {
  APP_URL: "https://bi.ejemplo.test",
  AUTH_SECRET: randomBytes(48).toString("base64"),
  TICK_SECRET: randomBytes(48).toString("base64"),
  MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
};
const SAMPLE_DATABASE_URL = "postgres://mixto:clave@db:5432/mixto";

/** Variables the compose gives to a service, with `${X:-d}` resolved to `d` or to the example. */
function composeEnvironment(compose: string, service: string): Record<string, string> {
  const lines = compose.split("\n");
  const start = lines.indexOf(`  ${service}:`);
  expect(start, `servicio ${service}`).toBeGreaterThan(-1);
  const env: Record<string, string> = {};
  let inside = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line)) break;
    if (line === "    environment:") {
      inside = true;
      continue;
    }
    if (inside && /^ {4}\S/.test(line)) break;
    const match = /^ {6}([A-Z0-9_]+): (.*)$/.exec(line);
    if (!inside || !match) continue;
    const [, name = "", raw = ""] = match;
    const value = raw.trim();
    if (value === "*database-url") {
      env[name] = SAMPLE_DATABASE_URL;
      continue;
    }
    // Like the compose: each `${...}` of the value is replaced, whether alone or inside a list.
    env[name] = value.replace(
      /\$\{([A-Z0-9_]+)(?::-([^}]*)|:\?[^}]*)?\}/g,
      (_all, variable: string, fallback: string | undefined) => SAMPLE[variable] ?? fallback ?? "",
    );
  }
  return env;
}

function envFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) env[match[1] ?? ""] = match[2] ?? "";
  }
  return env;
}

describe("modo servidor (deploy/server/compose.yaml)", () => {
  const compose = read("deploy/server/compose.yaml");

  it("la app arranca con las variables que le da el compose", () => {
    const env = composeEnvironment(compose, "app");
    const config = loadConfig(env);
    expect(config.RUN_MODE).toBe("server");
    expect(config.INSTANCE_COUNT).toBe(2);
    expect(config.CACHE_DRIVER).toBe("postgres");
    expect(config.FILES_DRIVER).toBe("disk");
    expect(config.CLIENT_IP_HEADER).toBe("x-real-ip");
  });

  it("el compose solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(composeEnvironment(compose, "app"))) {
      expect(known.has(name), name).toBe(true);
    }
  });

  it("lo que la app lee de la base se puede fijar desde .env: el compose pasa cada DATABASE_*", () => {
    // The compose only gives the app the variables it names. A `DATABASE_*` missing here can be
    // written in `.env` and never arrives: the app keeps its default value, without notice (review:
    // the four pool deadlines, ADR 0088).
    const env = composeEnvironment(compose, "app");
    const database = Object.keys(configSchema.shape).filter((name) => name.startsWith("DATABASE_"));
    expect(database).toContain("DATABASE_QUERY_TIMEOUT_SECONDS");
    for (const name of database) {
      expect(name in env, `falta ${name} en el servicio app de deploy/server/compose.yaml`).toBe(
        true,
      );
    }
    // With nothing in `.env`, the app defaults hold.
    const config = loadConfig(env);
    expect([
      config.DATABASE_CONNECT_TIMEOUT_SECONDS,
      config.DATABASE_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_LONG_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_KEEPALIVE_SECONDS,
    ]).toEqual([10, 30, 900, 30]);
  });

  it("lo que la app lee de Redis se puede fijar desde .env: el compose pasa cada REDIS_*, y la caché de fábrica sigue en la base", () => {
    // The same as with the database: a `REDIS_*` missing here is written in `.env` and never
    // arrives.
    const env = composeEnvironment(compose, "app");
    const redis = Object.keys(configSchema.shape).filter((name) => name.startsWith("REDIS_"));
    expect(redis).toContain("REDIS_COMMAND_TIMEOUT_SECONDS");
    for (const name of redis) {
      expect(name in env, `falta ${name} en el servicio app de deploy/server/compose.yaml`).toBe(
        true,
      );
    }
    expect(env.CACHE_DRIVER).toBe("postgres");
    expect(loadConfig(env).REDIS_COMMAND_TIMEOUT_SECONDS).toBe(3);
  });

  it("la base del compose va declarada: la app y la migración la aceptan sin cifrar", () => {
    for (const service of ["app", "migrate"]) {
      const env = composeEnvironment(compose, service);
      const networks = (env.PLAINTEXT_NETWORKS ?? "").split(",").filter((item) => item !== "");
      expect(networks, service).toEqual(["db"]);
      expect(
        databaseTransportProblems({
          DATABASE_URL: env.DATABASE_URL ?? "",
          PLAINTEXT_NETWORKS: networks,
        }),
        service,
      ).toEqual([]);
    }
  });

  it("con CACHE_DRIVER=redis y su dirección en .env, la app arranca; sin la dirección, no", () => {
    const env = composeEnvironment(compose, "app");
    // What the guide asks next to `REDIS_URL`: declare `redis`, the compose internal network.
    const withRedis = {
      ...env,
      CACHE_DRIVER: "redis",
      REDIS_URL: "redis://:clave@redis:6379",
      PLAINTEXT_NETWORKS: "redis",
    };
    const config = loadConfig(withRedis);
    expect(config.CACHE_DRIVER).toBe("redis");
    expect(config.RUN_MODE).toBe("server");
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "" })).toThrow(/REDIS_URL/);
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "redis://:clave@redis:nope" })).toThrow(
      /REDIS_URL/,
    );
  });

  it("el Redis del compose se declara, no se adivina: sin `redis` en PLAINTEXT_NETWORKS la app no arranca", () => {
    const env = composeEnvironment(compose, "app");
    // From the factory only the compose database goes, and the guide asks to add `redis` with
    // `REDIS_URL`.
    expect(env.PLAINTEXT_NETWORKS).toBe("db,");
    const guide = read("docs/deployment/server.md");
    expect(guide).toContain("PLAINTEXT_NETWORKS=redis");
    const withRedis = { ...env, CACHE_DRIVER: "redis", REDIS_URL: "redis://:clave@redis:6379" };
    expect(() => loadConfig(withRedis)).toThrow(/REDIS_URL[\s\S]*PLAINTEXT_NETWORKS/);
    expect(loadConfig({ ...withRedis, PLAINTEXT_NETWORKS: "redis" }).CACHE_DRIVER).toBe("redis");
    // With encryption there is no need to declare anything.
    expect(loadConfig({ ...withRedis, REDIS_URL: "rediss://:clave@redis:6379" }).CACHE_DRIVER).toBe(
      "redis",
    );
  });

  it("el Redis del compose es opcional: va en un perfil, con la imagen fijada, con clave y sin puertos", () => {
    const lines = compose.split("\n");
    const start = lines.indexOf("  redis:");
    expect(start, "servicio redis").toBeGreaterThan(-1);
    const end = lines.findIndex((line, i) => i > start && /^ {2}\S/.test(line));
    const block = lines.slice(start, end === -1 ? undefined : end).join("\n");
    expect(block).toMatch(/profiles: \["redis"\]/);
    // An exact version, not a tag that moves.
    expect(block).toMatch(/image: redis:\d+\.\d+\.\d+(-alpine)?$/m);
    expect(block).toContain("--requirepass");
    expect(block).not.toMatch(/^\s+ports:/m);
    // No other service depends on it: without the profile, the compose is the usual one.
    expect(compose.replace(block, "")).not.toMatch(
      /depends_on:[^\n]*\n(\s+[a-z]+:\n\s+condition[^\n]*\n)*\s+redis:/,
    );
    expect(compose.replace(block, "")).not.toMatch(/^\s+- redis$/m);
  });

  it("la cabecera de la dirección que lee la app es la que pone el proxy", () => {
    const caddy = read("deploy/server/Caddyfile");
    expect(caddy).toMatch(/header_up X-Real-IP \{remote_host\}/);
    // And the task entry point is not left open to the outside.
    expect(caddy).toMatch(/@internal path \/api\/internal\/\*\n\s*respond @internal 404/);
  });

  it("el programador y la app usan el mismo secreto de tareas", () => {
    expect(composeEnvironment(compose, "scheduler").TICK_SECRET).toBe(SAMPLE.TICK_SECRET);
  });
});

describe("modo serverless (deploy/serverless/serverless.env.example)", () => {
  const example = envFile(read("deploy/serverless/serverless.env.example"));
  // The address header depends on the platform: the example leaves it to fill in, like the secrets
  // (ADR 0133). A made-up name.
  const filled = {
    ...example,
    ...SAMPLE,
    S3_ACCESS_KEY_ID: "llave",
    S3_SECRET_ACCESS_KEY: "x",
    CLIENT_IP_HEADER: "x-direccion-inventada",
  };

  it("con los secretos puestos, el ejemplo pasa la validación", () => {
    const config = loadConfig(filled);
    expect(config.RUN_MODE).toBe("serverless");
    expect(config.FILES_DRIVER).toBe("s3");
    expect(config.CACHE_DRIVER).toBe("postgres");
  });

  it("el ejemplo solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(example)) expect(known.has(name), name).toBe(true);
  });

  it("con la caché en Redis arranca, y sin su dirección no", () => {
    const withRedis = {
      ...filled,
      CACHE_DRIVER: "redis",
      REDIS_URL: "rediss://:clave@redis.ejemplo.test:6379",
    };
    expect(loadConfig(withRedis).CACHE_DRIVER).toBe("redis");
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "" })).toThrow(/REDIS_URL/);
    // The deadlines of the example (commented out) are those of the app.
    expect(read("deploy/serverless/serverless.env.example")).toContain(
      "# REDIS_COMMAND_TIMEOUT_SECONDS=",
    );
  });

  it("la base del ejemplo pide TLS verificado, con verify-full, y sin eso la app no arranca (ADR 0120)", () => {
    expect(example.DATABASE_URL).toContain("sslmode=verify-full");
    const config = loadConfig(filled);
    expect(databaseTransportProblems(config)).toEqual([]);
    const withoutTls = { ...config, DATABASE_URL: example.DATABASE_URL?.split("?")[0] ?? "" };
    expect(databaseTransportProblems(withoutTls).map((p) => p.variable)).toEqual(["DATABASE_URL"]);
    // The guides recommend verify-full, not require: in pg 9 require stops verifying.
    for (const guide of ["docs/installation.md", "docs/deployment/serverless.md"]) {
      expect(read(guide), guide).toContain("sslmode=verify-full");
    }
  });

  it("sin CLIENT_IP_HEADER no arranca, y el error la nombra y dice qué hacer (ADR 0133)", () => {
    // The example leaves it empty for whoever installs to fill in: as is, it does not start.
    expect(example.CLIENT_IP_HEADER).toBe("");
    const attempt = () => loadConfig({ ...filled, CLIENT_IP_HEADER: "" });
    expect(attempt).toThrow(/CLIENT_IP_HEADER is required when RUN_MODE=serverless/);
    expect(attempt).toThrow(/header in which the platform puts the address/);
    expect(attempt).toThrow(/docs\/deployment\/serverless\.md/);
    // The guide says so, with the note for whoever already has an installation and updates.
    const guide = read("docs/deployment/serverless.md");
    expect(guide).toContain("CLIENT_IP_HEADER");
    expect(guide).toMatch(/If you already have an installation/);
  });

  it("sin disco ni memoria compartida: con cualquiera de los dos no arranca", () => {
    expect(() => loadConfig({ ...filled, FILES_DRIVER: "disk" })).toThrow(/FILES_DRIVER/);
    expect(() => loadConfig({ ...filled, CACHE_DRIVER: "memory" })).toThrow(/CACHE_DRIVER/);
  });
});

/** Names of environment variables cited in the configuration section of `docs/installation.md`. */
function installationGuideVariables(markdown: string): string[] {
  const start = markdown.indexOf("## 2. Write the configuration");
  const end = markdown.indexOf("## 3. Create the tables");
  expect(start, "sección 2 de docs/installation.md").toBeGreaterThan(-1);
  expect(end, "sección 3 de docs/installation.md").toBeGreaterThan(start);
  const section = markdown.slice(start, end);
  const found = new Set<string>();
  for (const match of section.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
    // The `NODE_*` are Node's, not of the app configuration: they do not go in its example.
    if (match[1] && !match[1].startsWith("NODE_")) found.add(match[1]);
  }
  return [...found].sort();
}

describe("ejemplo de entorno (apps/web/.env.example)", () => {
  const example = envFile(read("apps/web/.env.example"));
  const guideVars = installationGuideVariables(read("docs/installation.md"));

  it("trae todas las variables que nombra docs/installation.md", () => {
    expect(guideVars.length).toBeGreaterThan(0);
    for (const name of guideVars) {
      expect(name in example, `falta ${name} en apps/web/.env.example`).toBe(true);
    }
  });

  it("solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(example)) expect(known.has(name), name).toBe(true);
  });

  it("con los secretos puestos, el ejemplo pasa la validación", () => {
    const config = loadConfig({ ...example, ...SAMPLE });
    expect(config.RUN_MODE).toBe("server");
    expect(config.CACHE_DRIVER).toBe("postgres");
    expect(config.FILES_DRIVER).toBe("disk");
  });
});
